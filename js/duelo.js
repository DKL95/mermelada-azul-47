/* ============================================================
   duelo.js — duelo en tiempo real (dinero o puntos).

   - Cada quien juega un día en su propia crepería, al mismo tiempo.
   - Los clientes son los mismos para los dos: el anfitrión arma la
     lista (quién llega y a qué segundo) y se la manda al otro.
     Si no hay lugar, el cliente espera a que se desocupe uno.
   - Arriba se ve cómo vas tú y cómo va el otro (dinero o puntos,
     según lo que eligieron al crear la sala).
   - Al terminar los dos su día, gana quien tenga más. Cada quien se
     queda con lo que ganó; el ganador se lleva Chispitas extra.
   - Rendirse (o desconectarse más de 10 s) = pierdes el duelo.
   - Se juega en un estado temporal: la partida normal no cambia
     (solo se le suma el dinero ganado en el duelo).

   Uso: import { iniciarDuelo, rendirseDuelo } from './duelo.js';
   ============================================================ */
import { CONFIG } from './config.js';
import { estado, actualizar, entrarModoTemporal, salirModoTemporal, hoyNuevo } from './state.js';
import { juego, on, abrirCoop as abrirTemporal, refrescar, intervaloLlegada } from './turno.js';
import { crearCliente } from './clientes.js';
import { HORA_PICO } from './data/eventos.js';
import { mostrarModal, cerrarModal, aviso, dinero } from './ui.js';
import { sonidos } from './audio.js';
import { t } from './idioma.js';
import { nombreJugador, limpiarNombre, registrarDuelo } from './ranking.js';
import { ganarChispitas, textoChispitas } from './cartera.js';

const PREMIO_GANAR = 5;        // Chispitas al ganador
const PREMIO_EMPATE = 2;
const GRACIA_MS = 10000;       // si el otro desaparece más que esto, pierde
const ESPERA_FINAL_MS = 150000; // máximo que se espera a que el otro termine su día
const MAX_AGENDA = 60;

let duelo = null;

export const enDuelo = () => Boolean(duelo);

const escapar = (texto) => String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numero = (v, min = 0, max = 1e9) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));

/** Lo que se compara: dinero ganado hoy o puntos. */
const valorDe = (m) => (duelo?.modo === 'puntos' ? m.p : m.g);
const formato = (v) => (duelo?.modo === 'puntos' ? t('{n} pts', { n: numero(v).toLocaleString('es-MX') }) : dinero(v));

/** La lista de clientes del día (la arma el anfitrión, con su estado temporal ya puesto). */
function crearAgenda() {
  const lista = [];
  const fin = CONFIG.duracionTurnoSegundos - 15; // dejan de llegar 15 s antes de cerrar
  let seg = 2;
  while (seg < fin && lista.length < MAX_AGENDA) {
    const c = crearCliente(lista.slice(-3).map((x) => x.c), null);
    lista.push({ t: Math.round(seg * 10) / 10, c });
    const avance = seg / CONFIG.duracionTurnoSegundos;
    // Un poco más seguido que un día normal: es una carrera
    seg += intervaloLlegada(avance >= HORA_PICO.desde && avance < HORA_PICO.hasta) * 0.8;
  }
  return lista;
}

/** La que llega del otro teléfono: solo lo que tiene forma de agenda. */
function limpiarAgenda(lista) {
  if (!Array.isArray(lista)) return [];
  return lista.filter((x) => x && Number.isFinite(x.t) && x.c && typeof x.c.id === 'string' && x.c.pedido)
    .slice(0, MAX_AGENDA).sort((a, b) => a.t - b.t);
}

/** Mis números ahorita. */
function misNumeros() {
  const e = estado();
  return { g: numero(e.hoy?.ganado), p: numero(e.duelo?.puntos), n: numero(e.duelo?.crepas) };
}

/** Empieza el duelo (los dos están en la sala y el anfitrión tocó «Empezar»). */
export function iniciarDuelo(sala, { dia = 1, agenda = null } = {}) {
  if (duelo) return;
  const [anf, inv] = sala.jugadores();
  const otro = sala.anfitrion ? inv : anf;
  if (!otro || (!sala.anfitrion && !agenda)) { sala.salir(); return; }
  duelo = {
    sala,
    canal: sala.canal,
    modo: sala.modo === 'puntos' ? 'puntos' : 'dinero',
    otro: { id: otro.id, nombre: limpiarNombre(otro.nombre || '') || '?' },
    rival: { g: 0, p: 0, n: 0 },
    miFinal: null,
    rivalFinal: null,
    terminado: false,
    relojes: [],
    gracia: 0,
    espera: 0,
    marcador: null,
  };
  const diaComun = Math.min(Math.max(Math.round(dia) || 1, 1), 30);
  entrarModoTemporal((e) => {
    e.duelo = { modo: duelo.modo, rival: duelo.otro.nombre, puntos: 0, crepas: 0, perfectas: 0, racha: 0 };
    e.dia = diaComun;
    e.dinero = 0;               // arriba se ve lo que llevas ganado en el duelo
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
  if (sala.anfitrion) {
    agenda = crearAgenda();
    duelo.canal.enviar('empezar', { modo: duelo.modo, dia: diaComun, agenda });
  }
  juego.agenda = limpiarAgenda(agenda);
  abrirTemporal();

  const c = duelo.canal;
  c.on('marcador', (d) => {
    if (!duelo) return;
    duelo.rival = { g: numero(d?.g), p: numero(d?.p), n: numero(d?.n) };
    pintarMarcador();
  });
  c.on('final', (d) => {
    if (!duelo || duelo.rivalFinal) return;
    duelo.rivalFinal = { g: numero(d?.g), p: numero(d?.p), n: numero(d?.n), rendido: Boolean(d?.rendido) };
    duelo.rival = { ...duelo.rivalFinal };
    pintarMarcador();
    if (duelo.rivalFinal.rendido && !duelo.miFinal) aviso(`🏳️ ${t('{nombre} se rindió: ¡ganaste! Termina tu día', { nombre: duelo.otro.nombre })}`);
    revisarFin();
  });
  c.alPresencia(vigilarRival);
  duelo.relojes.push(setInterval(() => { enviarMarcador(); pintarMarcador(); }, 1000));
  crearMarcador();
  aviso(`⚔️ ${t('¡Empieza el duelo contra {nombre}!', { nombre: duelo.otro.nombre })}`);
}

function enviarMarcador() {
  if (!duelo || duelo.miFinal) return;
  duelo.canal.enviar('marcador', misNumeros());
}

// Cada crepa cobrada: se avisa ya (sin esperar al siguiente segundo)
on('cobro', () => { if (duelo && !duelo.miFinal) { enviarMarcador(); pintarMarcador(); } });

// ---------- Marcador (arriba de la pantalla) ----------

function crearMarcador() {
  const el = document.createElement('div');
  el.className = 'marcador-duelo';
  el.setAttribute('aria-live', 'polite');
  document.getElementById('app').appendChild(el);
  duelo.marcador = el;
  pintarMarcador();
}

function pintarMarcador() {
  if (!duelo?.marcador) return;
  const yo = duelo.miFinal || misNumeros();
  const vYo = valorDe(yo), vOtro = valorDe(duelo.rival);
  duelo.marcador.innerHTML = `
    <span class="${vYo >= vOtro ? 'va-ganando' : ''}">${t('Tú')} <b>${formato(vYo)}</b></span>
    <i>⚔️</i>
    <span class="${vOtro > vYo ? 'va-ganando' : ''}">${escapar(duelo.otro.nombre)} <b>${formato(vOtro)}</b></span>`;
}

// ---------- Fin ----------

/** Termina mi día (por reloj o porque me rendí): regreso a mi partida con lo que gané. */
function cerrarMiDia(final) {
  if (!duelo || duelo.miFinal) return;
  duelo.miFinal = final;
  duelo.canal.enviar('final', final);
  juego.abierto = false;
  juego.clientes = [];
  juego.agenda = null;
  salirModoTemporal();
  actualizar((e) => {
    e.dinero += final.g;
    e.stats.dineroTotal += final.g;
  });
  refrescar();
  pintarMarcador();
  revisarFin();
}

on('finDuelo', (d) => {
  if (!duelo) return;
  cerrarMiDia({ g: numero(d.ganado), p: numero(d.puntos), n: numero(d.crepas), rendido: false });
});

/** Botón «Terminar»: rendirse (pierdes, pero te quedas con lo que llevas). */
export async function rendirseDuelo() {
  if (!duelo || duelo.miFinal) return;
  const ok = await mostrarModal({
    titulo: t('¿Rendirte?'),
    contenido: `<p style="text-align:center">${t('Si terminas ahora, pierdes el duelo. Te quedas con lo que llevas ganado.')}</p>`,
    botones: [{ texto: t('Seguir jugando'), valor: null }, { texto: t('Rendirme'), clase: 'btn-peligro', valor: 'ok' }],
  });
  if (ok !== 'ok' || !duelo || duelo.miFinal) return;
  cerrarMiDia({ ...misNumeros(), rendido: true });
}

/** Si el otro desaparece más de 10 s sin haber terminado, pierde. */
function vigilarRival(mapa) {
  if (!duelo || duelo.terminado || duelo.rivalFinal) return;
  if (mapa.has(duelo.otro.id)) { clearTimeout(duelo.gracia); duelo.gracia = 0; return; }
  if (!duelo.canal.unido || duelo.gracia) return; // sin conexión propia: ya volverá
  duelo.gracia = setTimeout(() => {
    if (!duelo || duelo.rivalFinal) return;
    duelo.rivalFinal = { ...duelo.rival, rendido: true };
    aviso(`📶 ${t('Se perdió la conexión con {nombre}', { nombre: duelo.otro.nombre })}`);
    revisarFin();
  }, GRACIA_MS);
}

/** Ya terminé: si el otro también, el resultado; si no, a esperarlo. */
function revisarFin() {
  if (!duelo || duelo.terminado || !duelo.miFinal) return;
  if (duelo.rivalFinal || duelo.miFinal.rendido) { mostrarResultado(); return; }
  if (duelo.espera) return;
  // Si tarda demasiado, se decide con lo último que se supo de él
  duelo.espera = setTimeout(() => { if (duelo && !duelo.rivalFinal) { duelo.rivalFinal = { ...duelo.rival }; mostrarResultado(); } }, ESPERA_FINAL_MS);
  const cont = document.createElement('div');
  cont.innerHTML = `<p style="text-align:center">${t('Terminaste tu día. Esperando a que {nombre} termine el suyo…', { nombre: `<b>${escapar(duelo.otro.nombre)}</b>` })} ⏳</p>`;
  mostrarModal({ titulo: `⚔️ ${t('Duelo')}`, contenido: cont, botones: [], cerrarAlTocarFuera: false });
}

async function mostrarResultado() {
  const d = duelo;
  if (!d || d.terminado) return;
  d.terminado = true;
  d.relojes.forEach(clearInterval);
  clearTimeout(d.gracia);
  clearTimeout(d.espera);
  d.marcador?.remove();
  duelo = null;
  cerrarModal({ forzar: true }); // la de "esperando"

  const yo = d.miFinal;
  const el = d.rivalFinal || { ...d.rival, rendido: true };
  const clave = d.modo === 'puntos' ? 'p' : 'g';
  let resultado;
  if (yo.rendido && !el.rendido) resultado = 'perdio';
  else if (el.rendido && !yo.rendido) resultado = 'gano';
  else resultado = yo[clave] > el[clave] ? 'gano' : yo[clave] < el[clave] ? 'perdio' : 'empate';

  const premio = resultado === 'gano' ? PREMIO_GANAR : resultado === 'empate' ? PREMIO_EMPATE : 0;
  if (premio) ganarChispitas(premio);
  registrarDuelo({ resultado, modo: d.modo });
  d.sala.salir();
  sonidos.campana();
  if (resultado === 'gano') sonidos.encantado();

  const titulo = resultado === 'gano' ? `🏆 ${t('¡Ganaste el duelo!')}` : resultado === 'empate' ? `🤝 ${t('¡Empate!')}` : `😅 ${t('Esta vez ganó {nombre}', { nombre: d.otro.nombre })}`;
  const fmt = (v) => (d.modo === 'puntos' ? t('{n} pts', { n: numero(v).toLocaleString('es-MX') }) : dinero(v));
  const nota = el.rendido && !yo.rendido ? `<p class="menu-nota">${t('{nombre} se rindió o se desconectó.', { nombre: escapar(d.otro.nombre) })}</p>`
    : yo.rendido ? `<p class="menu-nota">${t('Te rendiste.')}</p>` : '';
  await mostrarModal({
    titulo,
    contenido: `<div class="resumen-dia">
      <div class="duelo-final">
        <div class="${resultado === 'gano' ? 'ganador' : ''}"><small>${escapar(nombreJugador())} (${t('tú')})</small><b>${fmt(yo[clave])}</b><span>🥞 ${yo.n}</span></div>
        <i>⚔️</i>
        <div class="${resultado === 'perdio' ? 'ganador' : ''}"><small>${escapar(d.otro.nombre)}</small><b>${fmt(el[clave])}</b><span>🥞 ${el.n}</span></div>
      </div>
      ${nota}
      <div><span>💰 ${t('Ganaste en el duelo')}</span><b>+${dinero(yo.g)}</b></div>
      ${premio ? `<div class="total"><span>🎁 ${t('Premio')}</span><b>+${textoChispitas(premio)}</b></div>` : ''}
      <p class="menu-nota">${t('El dinero se sumó a tu partida. Tu día normal sigue igual.')}</p>
    </div>`,
    botones: [{ texto: t('¡Va!'), clase: 'btn-primario' }],
    cerrarAlTocarFuera: false,
  });
}
