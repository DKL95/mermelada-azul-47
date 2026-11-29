/* ============================================================
   coop.js — co-op: dos jugadores atienden una sola crepería.

   - El anfitrión (quien creó la sala) lleva el día: su turno.js crea
     a los clientes, mueve el reloj, califica y cobra. Cada segundo (y
     en cada cambio) le manda al invitado cómo va todo.
   - El invitado ve a los mismos clientes; cuando toma un pedido o
     entrega una crepa de su charola, se lo manda al anfitrión.
   - Cada quien cocina en su propia plancha y tiene su charola.
   - Caben hasta 5 clientes. No hay bebidas ni costo de insumos.
   - Se juega en un estado temporal (como el sin fin): la partida
     normal no cambia. Al terminar, a cada quien se le suma la
     MITAD de lo que ganaron juntos.
   - Si uno se sale (o se desconecta más de 10 s), se acaba para los
     dos y se reparte lo que llevaban.

   Uso: import { iniciarCoop, salirCoop } from './coop.js';
   ============================================================ */
import { estado, actualizar, entrarModoTemporal, salirModoTemporal, hoyNuevo } from './state.js';
import { juego, on, abrirCoop, refrescar, emitirLocal, tomarPedido, cobrar } from './turno.js';
import { mostrarModal, aviso, dinero } from './ui.js';
import { sonidos } from './audio.js';
import { t } from './idioma.js';
import { idJugador, nombreJugador, limpiarNombre } from './ranking.js';
import { ganarChispitas } from './cartera.js';

const GRACIA_MS = 10000;      // si el otro desaparece más que esto, se acaba
const SIN_NOTICIAS_MS = 15000; // invitado: si el anfitrión no manda nada en este tiempo, se acaba
const CADA_MS = 1000;          // el anfitrión manda cómo va todo cada segundo (y en cada cambio)

let partida = null;

export const enCoop = () => Boolean(partida);

const escapar = (texto) => String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numero = (v, min = 0, max = 1e9) => Math.min(max, Math.max(min, Number(v) || 0));

/** Empieza la partida (los dos ya están en la sala y el anfitrión tocó «Empezar»). */
export function iniciarCoop(sala, { dia = 1 } = {}) {
  if (partida) return;
  const [anf, inv] = sala.jugadores();
  const otro = sala.anfitrion ? inv : anf;
  if (!otro) { sala.salir(); return; }
  const yo = idJugador();
  partida = {
    sala,
    canal: sala.canal,
    anfitrion: sala.anfitrion,
    otro: { id: otro.id, nombre: limpiarNombre(otro.nombre || '') || '?' },
    porJugador: { [yo]: 0, [otro.id]: 0 },
    resumen: { ganado: 0, vendidas: 0, perdidos: 0 },
    terminada: false,
    ultimoAviso: Date.now(),
    relojes: [],
    gracia: 0,
    envioPendiente: 0,
  };

  entrarModoTemporal((e) => {
    e.coop = { otro: partida.otro.nombre };
    e.dia = Math.min(Math.max(Math.round(dia) || 1, 1), 30);
    e.dinero = 0;               // arriba se ve lo que llevan ganado juntos
    e.reputacion = 4;
    e.segundosTurno = 0;
    e.evento = null;
    e.desbloqueados = ['*'];    // los dos con todos los ingredientes
    e.charola = [];
    e.hoy = hoyNuevo(4);
    e.ajustes.dificultad = 'normal';
    e.ajustes.costoInsumos = false;
    return e;
  });
  juego.red = { rol: sala.anfitrion ? 'anfitrion' : 'invitado', yo, enviar: (evento, datos) => partida?.canal.enviar(evento, datos) };
  abrirCoop();

  const c = partida.canal;
  if (partida.anfitrion) {
    c.on('tomar', (d) => { const cl = buscar(d?.id); if (cl) tomarPedido(cl); });
    c.on('entregar', recibirEntrega);
    partida.relojes.push(setInterval(enviarEstado, CADA_MS));
    enviarEstado();
  } else {
    c.on('estado', aplicarEstado);
    c.on('cobro', recibirCobro);
    c.on('rechazo', (d) => {
      if (d?.crepa && typeof d.crepa === 'object') actualizar((e) => { e.charola.push(d.crepa); });
      aviso(`📦 ${t('Ese cliente ya estaba atendido: la crepa regresó a tu charola')}`);
    });
    c.on('fin', (d) => terminar(resumenDe(d)));
    partida.relojes.push(setInterval(() => {
      if (partida && Date.now() - partida.ultimoAviso > SIN_NOTICIAS_MS) {
        aviso(`📶 ${t('Se perdió la conexión con {nombre}', { nombre: partida.otro.nombre })}`);
        terminar(partida.resumen);
      }
    }, 2000));
  }
  c.on('salir', () => {
    if (!partida) return;
    aviso(`👋 ${t('{nombre} terminó la partida', { nombre: partida.otro.nombre })}`);
    terminar(partida.anfitrion ? resumenAnfitrion() : partida.resumen);
  });
  c.alPresencia(vigilarCompanero);
  aviso(`🤝 ${t('¡A trabajar en equipo con {nombre}!', { nombre: partida.otro.nombre })}`);
}

const buscar = (id) => juego.clientes.find((c) => c.id === id);

// ---------- Anfitrión ----------

function resumenAnfitrion() {
  const h = estado().hoy;
  return { ganado: h.ganado, vendidas: h.vendidas, perdidos: h.perdidos, porJugador: { ...partida.porJugador } };
}

/** Manda cómo va todo (clientes, reloj, dinero) al invitado. */
function enviarEstado() {
  if (!partida?.anfitrion || partida.terminada) return;
  clearTimeout(partida.envioPendiente);
  partida.envioPendiente = 0;
  const e = estado();
  const r = resumenAnfitrion();
  partida.canal.enviar('estado', {
    s: e.segundosTurno, g: r.ganado, v: r.vendidas, p: r.perdidos, j: r.porJugador, rep: e.reputacion,
    c: juego.clientes.filter((x) => !x.borrar).map(({ yaSeQuejo, ...x }) => x),
  });
}

/** Junta varios cambios seguidos en un solo envío. */
function programarEnvio() {
  if (!partida?.anfitrion || partida.terminada || partida.envioPendiente) return;
  partida.envioPendiente = setTimeout(enviarEstado, 100);
}

/** El invitado entregó una crepa de su charola. */
function recibirEntrega(d) {
  const cl = buscar(d?.id);
  const crepa = d?.crepa;
  const rechazar = () => partida.canal.enviar('rechazo', { crepa });
  if (!cl || cl.estado !== 'esperando' || !crepa || typeof crepa !== 'object') { rechazar(); return; }
  try {
    cobrar(cl, crepa, partida.otro.id);
  } catch (err) {
    console.warn('No se pudo calificar la crepa del otro jugador', err);
    rechazar();
  }
}

on('cambio', () => programarEnvio());
on('cobro', (d) => {
  if (!partida?.anfitrion || partida.terminada) return;
  const quien = d.quien || idJugador();
  partida.porJugador[quien] = (partida.porJugador[quien] || 0) + 1;
  partida.canal.enviar('cobro', {
    id: d.cliente.id, total: d.total, resultado: d.resultado, bonos: d.bonos, quien,
  });
  programarEnvio();
});
on('finCoop', () => {
  if (!partida?.anfitrion) return;
  const r = resumenAnfitrion();
  partida.canal.enviar('fin', r);
  terminar(r);
});

// ---------- Invitado ----------

function resumenDe(d) {
  return { ganado: numero(d?.g ?? d?.ganado), vendidas: numero(d?.v ?? d?.vendidas), perdidos: numero(d?.p ?? d?.perdidos),
    porJugador: d?.j ?? d?.porJugador ?? {} };
}

/** Llega cómo va todo: se acomodan los clientes (los mismos objetos, para no redibujarlos). */
function aplicarEstado(d) {
  if (!partida || partida.terminada || !Array.isArray(d?.c)) return;
  partida.ultimoAviso = Date.now();
  partida.resumen = resumenDe(d);
  actualizar((e) => {
    e.segundosTurno = numero(d.s, 0, 100000);
    e.dinero = partida.resumen.ganado;
    e.reputacion = numero(d.rep, 0, 5);
  });
  const antes = new Map(juego.clientes.map((c) => [c.id, c]));
  juego.clientes = d.c.filter((x) => x && typeof x.id === 'string').map((datos) => {
    const c = antes.get(datos.id);
    if (!c) return { ...datos };
    const estadoAntes = c.estado;
    Object.assign(c, datos);
    if (estadoAntes !== c.estado) {
      if (c.estado === 'pidiendo') sonidos.campana();
      if (c.estado === 'enojado') emitirLocal('seVa', c);
    }
    return c;
  });
  refrescar();
}

/** El anfitrión cobró una crepa (de cualquiera de los dos). */
function recibirCobro(d) {
  if (!partida || partida.terminada) return;
  const c = buscar(d?.id);
  if (c && d.resultado) Object.assign(c, { estado: 'atendido', resultado: d.resultado });
  const bonos = Array.isArray(d?.bonos) ? d.bonos : [];
  if (d?.quien === idJugador()) ganarChispitas(bonos.reduce((s, b) => s + numero(b?.chispitas, 0, 5), 0));
  emitirLocal('cobro', { cliente: c || { id: d?.id }, total: numero(d?.total), puntos: 0, resultado: d?.resultado, bonos, quien: d?.quien });
  refrescar();
}

// ---------- Los dos ----------

/** Si el otro desaparece de la sala más de 10 s, se acaba. */
function vigilarCompanero(mapa) {
  if (!partida || partida.terminada) return;
  if (mapa.has(partida.otro.id)) { clearTimeout(partida.gracia); partida.gracia = 0; return; }
  if (!partida.canal.unido || partida.gracia) return; // sin conexión propia: ya volverá
  partida.gracia = setTimeout(() => {
    if (!partida) return;
    aviso(`📶 ${t('Se perdió la conexión con {nombre}', { nombre: partida.otro.nombre })}`);
    terminar(partida.anfitrion ? resumenAnfitrion() : partida.resumen);
  }, GRACIA_MS);
}

/** Botón «Terminar»: pregunta y se acaba para los dos. */
export async function salirCoop() {
  if (!partida) return;
  const ok = await mostrarModal({
    titulo: t('¿Terminar la partida?'),
    contenido: `<p style="text-align:center">${t('Se acaba para los dos y se reparte lo que llevan ganado.')}</p>`,
    botones: [{ texto: t('Seguir jugando'), valor: null }, { texto: t('Terminar'), clase: 'btn-peligro', valor: 'ok' }],
  });
  if (ok !== 'ok' || !partida) return;
  partida.canal.enviar('salir', {});
  terminar(partida.anfitrion ? resumenAnfitrion() : partida.resumen);
}

/** Fin: de vuelta a la partida normal con la mitad de lo ganado. */
async function terminar(resumen) {
  if (!partida || partida.terminada) return;
  const p = partida;
  p.terminada = true;
  p.relojes.forEach(clearInterval);
  clearTimeout(p.gracia);
  clearTimeout(p.envioPendiente);
  juego.abierto = false;
  juego.clientes = [];
  juego.red = null;
  salirModoTemporal();
  const ganado = numero(resumen?.ganado);
  const mitad = Math.round(ganado / 2);
  actualizar((e) => {
    e.dinero += mitad;
    e.stats.dineroTotal += mitad;
  });
  partida = null;
  p.sala.salir();
  refrescar();
  sonidos.campana();

  const mias = numero(resumen?.porJugador?.[idJugador()]);
  const suyas = numero(resumen?.porJugador?.[p.otro.id]);
  await mostrarModal({
    titulo: `🤝 ${t('¡Terminó el día en equipo!')}`,
    contenido: `<div class="resumen-dia">
      <div><span>🥞 ${t('Crepas vendidas')}</span><b>${numero(resumen?.vendidas)}</b></div>
      <div><span>👩‍🍳 ${escapar(nombreJugador())} (${t('tú')})</span><b>${mias}</b></div>
      <div><span>🧑‍🍳 ${escapar(p.otro.nombre)}</span><b>${suyas}</b></div>
      <div><span>😤 ${t('Clientes que se fueron')}</span><b>${numero(resumen?.perdidos)}</b></div>
      <div><span>💰 ${t('Ganaron juntos')}</span><b>${dinero(ganado)}</b></div>
      <div class="total"><span>🎁 ${t('Tu mitad')}</span><b>+${dinero(mitad)}</b></div>
      <p class="menu-nota">${t('Se sumó a tu dinero. Tu día normal sigue igual.')}</p>
    </div>`,
    botones: [{ texto: t('¡Va!'), clase: 'btn-primario' }],
    cerrarAlTocarFuera: false,
  });
}
