/* ============================================================
   turno.js — el día de trabajo: reloj, llegada de clientes,
   paciencia, comandas, bebidas, cobro, logros y cierre.

   Avisa a las pantallas con eventos:
     on('cambio', fn)    cambió la lista de clientes
     on('tic', fn)       ~4 veces por segundo (para barras de paciencia)
     on('cobro', fn)     se cobró una crepa  {cliente, total, resultado, bonos}
     on('seVa', fn)      un cliente se fue sin crepa
     on('logros', fn)    se ganaron logros  [logro, ...]
     on('horaPico', fn)  empezó la hora pico
     on('bebidas', fn)   cambió lo que hay en la barra de bebidas
     on('finDia', fn)    terminó el día
     on('finCoop', fn)   terminó el día en co-op (coop.js; en lugar de finDia)
     on('finDuelo', fn)  terminó el día de un duelo (duelo.js; en lugar de finDia)

   Co-op (coop.js pone juego.red): el anfitrión lleva el reloj y los
   clientes; el invitado solo los muestra y le manda sus acciones
   (tomar pedido, entregar una crepa de su charola).
   Duelo (duelo.js pone juego.agenda): cada quien juega su día, pero
   los clientes llegan de una lista que es igual para los dos.
   ============================================================ */
import { CONFIG } from './config.js';
import { estado, actualizar, hoyNuevo } from './state.js';
import { crearCliente, describirPedido } from './clientes.js';
import { calificar, textoResena } from './calificacion.js';
import { ABANDONO, RESENAS_NOVIO, alAzar } from './data/mensajes.js';
import { ingrediente } from './data/ingredientes.js';
import { multIntervalo, multReputacion } from './data/mejoras.js';
import { EVENTOS, HORA_PICO, evento } from './data/eventos.js';
import { revisarLogros } from './data/logros.js';
import { ganarChispitas } from './cartera.js';
import { sonidos } from './audio.js';
import { esRomantica } from './romance.js';
import { t } from './idioma.js';

export const LUGARES = 3;           // clientes que caben frente al mostrador
export const LUGARES_COOP = 5;      // en co-op caben más
export const lugares = () => (juego.red ? LUGARES_COOP : LUGARES);
export const MAX_BEBIDA = 2;        // vasos listos de cada bebida
const SEG_CAMINAR = 2.4;            // lo que tarda en llegar caminando
const SEG_DESPEDIDA = 2.6;          // lo que se queda antes de irse

// Estado del día (no se guarda: si cierras la app, los clientes se van)
export const juego = {
  abierto: false,
  clientes: [],
  siguienteNumero: 1,
  proximaLlegada: 0,
  pausas: 0,
  bebidas: {},        // vasos listos en la barra {id: cantidad}
  famosaVino: false,  // la crítica famosa ya llegó hoy
  novioHoy: false,    // hoy viene el novio
  novioVino: false,
  enHoraPico: false,
  forzarTipo: null,   // el siguiente cliente será de este tipo (famosa o pruebas)
  red: null,          // co-op: { rol: 'anfitrion'|'invitado', yo, enviar(evento, datos) } (coop.js)
  agenda: null,       // duelo: [{ t: segundo del día, c: cliente }] en orden de llegada (duelo.js)
};

const oyentes = {};
export function on(nombre, fn) { (oyentes[nombre] ||= []).push(fn); }
function emitir(nombre, datos) { (oyentes[nombre] || []).forEach((fn) => fn(datos)); }
/** Para coop.js: el invitado avisa a sus pantallas lo que pasó en el teléfono del anfitrión. */
export const emitirLocal = emitir;

// ---------- Apertura y cierre ----------

export function abrir() {
  if (juego.abierto) return;
  juego.abierto = true;
  juego.proximaLlegada = 1.5;
  sonidos.campana();
  emitir('cambio');
}

// ---------- Modo sin fin (ver sinfin.js) ----------
// El estado temporal trae e.sinfin = { vidas, puntos, crepas, perfectas, racha, rachaMax, segundos, perdioVida }

/** Empieza la partida sin fin (el estado temporal ya debe estar puesto). */
export function abrirSinFin() {
  juego.clientes = [];
  juego.siguienteNumero = 1;
  juego.bebidas = {};
  juego.famosaVino = false;
  juego.novioHoy = false;
  juego.enHoraPico = false;
  juego.forzarTipo = null;
  juego.abierto = true;
  juego.proximaLlegada = 2;
  sonidos.campana();
  emitir('cambio');
}

/** Co-op: se abre igual que el sin fin (el estado temporal ya debe estar puesto). */
export const abrirCoop = abrirSinFin;

/** Quita una vida; con la última, se acaba la partida. */
function perderVida(e) {
  if (!e.sinfin.perdioVida) e.sinfin.crepasAlPerder = e.sinfin.crepas; // para el logro de no perder vidas
  e.sinfin.vidas -= 1;
  e.sinfin.perdioVida = true;
  e.sinfin.racha = 0;
  if (e.sinfin.vidas <= 0) setTimeout(terminarSinFin, 1200); // que se alcance a ver lo que pasó
}

/** Se acaba la partida sin fin (sin vidas o porque la terminó). */
export function terminarSinFin() {
  if (!estado().sinfin || !juego.abierto) return;
  juego.abierto = false;
  juego.clientes = [];
  emitir('cambio');
  emitir('finSinFin', { ...estado().sinfin });
}

/** Avisa a las pantallas que cambió el estado del juego. */
export function refrescar() { emitir('cambio'); }

/** Puntos de una crepa entregada: hasta 1,000 por calidad, más bono de racha. */
export function puntosDe(pct, racha) {
  return Math.round(pct * 10 * (1 + Math.min(racha, 10) * 0.1));
}

export function diaTerminado() {
  if (estado().sinfin) return false; // el sin fin no cierra
  return estado().segundosTurno >= CONFIG.duracionTurnoSegundos;
}

/** Elige el evento del día (o ninguno). */
function elegirEvento(e) {
  const hoyReal = new Date();
  if (hoyReal.getMonth() === 1 && hoyReal.getDate() === 14) return 'san_valentin'; // 14 de febrero de verdad
  if (e.dia < 2 || Math.random() > 0.4) return null;
  const opciones = EVENTOS.filter((x) => x.id !== e.evento);
  const total = opciones.reduce((s, x) => s + x.peso, 0);
  let r = Math.random() * total;
  for (const x of opciones) { r -= x.peso; if (r <= 0) return x.id; }
  return null;
}

/** Empieza el día siguiente (después del resumen). */
export function siguienteDia() {
  actualizar((e) => {
    e.dia += 1;
    e.segundosTurno = 0;
    e.evento = elegirEvento(e);
    e.hoy = hoyNuevo(e.reputacion);
  });
  juego.siguienteNumero = 1;
  juego.bebidas = {};
  juego.famosaVino = false;
  juego.novioHoy = Math.random() < 0.5;  // la mitad de los días pasa a verte
  juego.novioVino = false;
  juego.enHoraPico = false;
  emitir('bebidas');
  emitir('cambio');
}

/** Fracción del día que ya pasó (0..1). */
function avanceDia() {
  return estado().segundosTurno / CONFIG.duracionTurnoSegundos;
}

// ---------- Acciones con clientes ----------

/** Lista de comandas pendientes (ya tomadas, esperando su crepa). */
export function comandas() {
  return juego.clientes.filter((c) => c.estado === 'esperando').sort((a, b) => a.numero - b.numero);
}

export function tomarPedido(c) {
  if (c.estado !== 'pidiendo') return;
  // Co-op: el invitado se lo pide al anfitrión (el número de comanda lo pone él)
  if (juego.red?.rol === 'invitado') { juego.red.enviar('tomar', { id: c.id }); return; }
  c.estado = 'esperando';
  c.numero = juego.siguienteNumero++;
  sonidos.pop();
  emitir('cambio');
}

// ---------- Barra de bebidas ----------

/** Pone un vaso listo en la barra (después de prepararlo). */
export function agregarBebida(id) {
  if ((juego.bebidas[id] || 0) >= MAX_BEBIDA) return false;
  juego.bebidas[id] = (juego.bebidas[id] || 0) + 1;
  if (estado().ajustes.costoInsumos) {
    const costo = ingrediente(id).costo;
    actualizar((e) => { e.dinero -= costo; e.hoy.insumos += costo; });
  }
  emitir('bebidas');
  return true;
}

/** Entrega la crepa #indice de la charola al cliente, la califica y le cobra. */
export function entregar(c, indice) {
  if (c.estado !== 'esperando') return;
  const enCharola = estado().charola[indice];
  if (!enCharola) return;
  actualizar((e) => { e.charola.splice(indice, 1); });
  // Co-op: el invitado se la manda al anfitrión, que califica y cobra
  if (juego.red?.rol === 'invitado') { juego.red.enviar('entregar', { id: c.id, crepa: enCharola }); return; }
  cobrar(c, enCharola, juego.red?.yo ?? null);
}

/** Califica una crepa y le cobra al cliente. quien: el id del jugador que la entregó (co-op). */
export function cobrar(c, enCharola, quien = null) {
  if (c.estado !== 'esperando') return;

  // Si pidió bebida y hay un vaso listo, se la llevamos también
  const crepa = { ...enCharola };
  const bebida = c.pedido.bebida;
  const conBebida = bebida && juego.bebidas[bebida] > 0;
  if (conBebida) { crepa.bebida = bebida; juego.bebidas[bebida]--; emitir('bebidas'); }

  const r = calificar(crepa, c);
  r.texto = textoResena(r, c);
  if (c.novio) {
    // El novio siempre queda encantado y deja una reseña cariñosa
    r.texto = alAzar(r.pct >= 70 ? RESENAS_NOVIO.perfecta : RESENAS_NOVIO.consuelo);
    r.emocion = 'encantado';
    r.categoria = 'encantado';
    r.estrellas = 5;
    r.propina = Math.round(c.precio * 0.5);
  }

  // Bonos: crepa perfecta y racha de clientes encantados seguidos
  const bonos = [];
  const racha = r.pct >= 90 ? (estado().hoy.racha || 0) + 1 : 0;
  if (r.pct >= 95) bonos.push({ texto: `✨ ${t('¡Crepa perfecta!')}`, monto: 10, chispitas: 1 });
  if (racha >= 2) bonos.push({ texto: `🔥 ${t('Racha x{n}', { n: racha })}`, monto: Math.min(25, 5 * (racha - 1)) });
  const extra = bonos.reduce((s, b) => s + b.monto, 0);
  // Si faltó la bebida, no se cobra
  const precio = bebida && !conBebida ? c.precio - (c.precioBebida || 0) : c.precio;
  const total = precio + r.propina + extra;

  let logros = [];
  let puntos = 0;
  actualizar((e) => {
    if (e.sinfin) {
      const sf = e.sinfin;
      sf.racha = r.pct >= 90 ? sf.racha + 1 : 0;
      sf.rachaMax = Math.max(sf.rachaMax, sf.racha);
      puntos = puntosDe(r.pct, sf.racha);
      sf.puntos += puntos;
      sf.crepas += 1;
      if (r.pct >= 95) sf.perfectas += 1;
      if (r.estrellas <= 1) perderVida(e);
    }
    e.dinero += total;
    e.hoy.vendidas += 1;
    e.hoy.ventas += precio;
    e.hoy.ganado += total;
    e.hoy.propinas += r.propina + extra;
    e.hoy.racha = racha;
    if (crepa.coccion?.etiqueta === 'quemada') e.hoy.quemadas += 1;
    e.records.crepasVendidas += 1;
    if (r.pct >= 95) e.records.crepasPerfectas += 1;
    actualizarStats(e, c, r, racha, total);

    // Reputación (la crítica famosa la mueve mucho más)
    let cambio = CAMBIO_REPUTACION[r.estrellas];
    if (c.novio) cambio = 0; // su reseña es de cariño, no cuenta para la reputación
    if (c.famosa) cambio = r.pct >= 90 ? 0.5 : r.pct >= 70 ? 0.1 : -0.3;
    if (cambio > 0) cambio *= multReputacion(e);
    e.reputacion = limitar(e.reputacion + cambio);

    guardarResena(e, c, r);
    if (e.duelo) {
      const d = e.duelo;
      d.racha = r.pct >= 90 ? d.racha + 1 : 0;
      puntos = puntosDe(r.pct, d.racha);
      d.puntos += puntos;
      d.crepas += 1;
      if (r.pct >= 95) d.perfectas += 1;
    }
    if (e.sinfin || e.coop || e.duelo) return; // los logros del sin fin se revisan al terminar la partida (sinfin.js); en co-op no hay
    logros = revisarLogros(e, { momento: 'entrega' });
    e.hoy.logros.push(...logros.map((l) => l.id));
  });
  // En co-op, las Chispitas de una crepa del otro jugador se las da su teléfono (coop.js)
  if (!juego.red || quien === juego.red.yo) ganarChispitas(bonos.reduce((s, b) => s + (b.chispitas || 0), 0));
  c.estado = 'atendido';
  c.resultado = r;
  c.salidaEn = SEG_DESPEDIDA + 1.5; // se queda un poco más para reaccionar
  sonidos.ching();
  emitir('cobro', { cliente: c, total, puntos, resultado: r, bonos, faltoBebida: bebida && !conBebida, quien });
  if (logros.length) emitir('logros', logros);
  emitir('cambio');
}

/** Estadísticas para los logros. */
function actualizarStats(e, c, r, racha, total) {
  const s = e.stats;
  if (c.pedido.salado && r.pct >= 50) s.saladas += 1;
  s.rachaMax = Math.max(s.rachaMax, racha);
  s.dineroTotal += total;
  if (r.estrellas === 5 && c.tipo === 'exigente') s.exigentes5 += 1;
  if (r.estrellas === 5 && c.tipo === 'gourmet' && !c.famosa) s.gourmets5 += 1;
  if (r.pct >= 90 && c.tipo === 'nino') s.ninosEncantados += 1;
  if (c.vip && !s.vips.includes(c.vip)) s.vips.push(c.vip);
  if (c.famosa && r.pct >= 90) s.famoso = true;
  if (c.pedido.combo && r.estrellas >= 4 && !s.combos.includes(c.pedido.combo)) s.combos.push(c.pedido.combo);
  if (c.pedido.salsas?.length && r.partes.decoracion >= 1 && !r.faltan.some((id) => c.pedido.salsas.includes(id))) s.salsaPerfecta += 1;
}

// Cuánto sube o baja la reputación según las estrellas
const CAMBIO_REPUTACION = { 5: 0.08, 4: 0.04, 3: 0, 2: -0.05, 1: -0.12 };
const limitar = (v) => Math.max(0, Math.min(5, v));

/** Guarda la reseña en el buzón (máximo 120, se borran las más viejas). */
function guardarResena(e, c, r) {
  e.resenas.push({
    id: c.id,
    dia: e.dia,
    estrellas: r.estrellas,
    pct: r.pct,
    texto: r.texto,
    emocion: r.emocion,
    nombre: c.nombre || null,
    apariencia: c.apariencia,
    pedido: describirPedido(c.pedido),
    partes: r.partes,
    leida: false,
  });
  if (e.resenas.length > 120) e.resenas.splice(0, e.resenas.length - 120);
}

// ---------- Pausa (ventanas abiertas, app en segundo plano) ----------

window.addEventListener('modal:abierto', () => { juego.pausas++; });
window.addEventListener('modal:cerrado', () => { juego.pausas = Math.max(0, juego.pausas - 1); });

// ---------- Ciclo principal ----------

/** Segundos hasta el siguiente cliente. pico: forzar si es hora pico (para armar la agenda del duelo). */
export function intervaloLlegada(pico = juego.enHoraPico) {
  const e = estado();
  // Sin fin: cada vez más seguido (de ~24 s hasta 7 s)
  if (e.sinfin) return Math.max(7, 24 - e.sinfin.segundos / 20) * (0.85 + Math.random() * 0.3);
  const dif = e.ajustes.dificultad;
  const [min, max] = dif === 'relajado' ? [38, 52] : dif === 'desafio' ? [20, 30] : [28, 40];
  // Cada día llega la gente un poquito más seguido
  const prisa = Math.min(10, (e.dia - 1) * 1.5);
  let seg = Math.max(12, min + Math.random() * (max - min) - prisa);
  // Buena reputación = más clientes (5★ → 25% más seguido; 1★ → 20% menos)
  seg *= 1.25 - 0.1 * e.reputacion;
  seg *= multIntervalo(e) * (evento(e.evento)?.llegadas || 1);
  if (pico) seg *= HORA_PICO.llegadas;
  if (juego.red) seg *= 0.65; // co-op: son dos cocinando
  return Math.max(juego.red ? 6 : 8, seg);
}

function lugarLibre() {
  const ocupados = new Set(juego.clientes.map((c) => c.lugar));
  const libres = [...Array(lugares()).keys()].filter((i) => !ocupados.has(i));
  return libres.length ? libres[Math.floor(Math.random() * libres.length)] : -1;
}

let ultimo = 0, acumTic = 0, acumReloj = 0;

function ciclo(ahora) {
  requestAnimationFrame(ciclo);
  const dt = Math.min(0.25, (ahora - (ultimo || ahora)) / 1000);
  ultimo = ahora;
  if (!juego.abierto || document.hidden) return;
  // En co-op el día no se pausa con las ventanas (el otro sigue jugando)
  if (juego.pausas > 0 && !juego.red && !juego.agenda) return;
  if (juego.red?.rol === 'invitado') { cicloInvitado(dt); return; }

  // Reloj del día (se guarda cada medio segundo, no en cada cuadro)
  const cerrando = diaTerminado();
  const sinfin = !!estado().sinfin;
  if (!cerrando) {
    acumReloj += dt;
    if (acumReloj >= 0.5) {
      const suma = acumReloj;
      acumReloj = 0;
      actualizar((e) => {
        if (e.sinfin) {
          // Sin fin: cuenta el tiempo y cada 45 s llegan clientes más difíciles (como si pasaran días)
          e.sinfin.segundos += suma;
          e.dia = Math.min(12, 1 + Math.floor(e.sinfin.segundos / 45));
        } else {
          e.segundosTurno = Math.min(CONFIG.duracionTurnoSegundos, e.segundosTurno + suma);
        }
      });
    }
  }

  // Hora pico
  const avance = avanceDia();
  const pico = !sinfin && avance >= HORA_PICO.desde && avance < HORA_PICO.hasta;
  if (pico !== juego.enHoraPico) {
    juego.enHoraPico = pico;
    if (pico) { juego.proximaLlegada = Math.min(juego.proximaLlegada, 2); emitir('horaPico'); }
  }

  // La crítica famosa llega una vez, ya avanzado el día
  if (!sinfin && estado().evento === 'famoso' && !juego.famosaVino && avance > 0.25 && !juego.forzarTipo) {
    juego.forzarTipo = 'famosa';
    juego.proximaLlegada = Math.min(juego.proximaLlegada, 1);
  }

  // El novio pasa a verte a media tarde (algunos días)
  if (!sinfin && !juego.red && juego.novioHoy && !juego.novioVino && avance > 0.5 && !juego.forzarTipo && estado().dia >= 2 && esRomantica()) {
    juego.forzarTipo = 'novio';
  }
  // Tutorial: el primer cliente llega rapidito y es tranquilo
  if (!sinfin && !estado().tutorialVisto && !juego.clientes.length && !juego.forzarTipo) {
    juego.forzarTipo = 'tranquilo';
    juego.proximaLlegada = Math.min(juego.proximaLlegada, 3);
  }

  // Duelo: llegan los de la agenda, a su hora (si no hay lugar, esperan a que se libere)
  if (juego.agenda) {
    const sig = juego.agenda[0];
    if (sig && estado().segundosTurno >= sig.t) {
      const lugar = lugarLibre();
      if (lugar >= 0) {
        juego.agenda.shift();
        const c = structuredClone(sig.c);
        c.lugar = lugar;
        c.llegaEn = SEG_CAMINAR;
        c.estado = 'llegando';
        juego.clientes.push(c);
        emitir('cambio');
      }
    }
  }
  // Llegadas (dejan de llegar 15 s antes de cerrar)
  juego.proximaLlegada -= dt;
  if (juego.agenda) juego.proximaLlegada = 999;
  const quedaTiempo = sinfin || estado().segundosTurno < CONFIG.duracionTurnoSegundos - 15;
  if (juego.proximaLlegada <= 0 && quedaTiempo) {
    const lugar = lugarLibre();
    if (lugar >= 0) {
      const c = crearCliente(juego.clientes, juego.forzarTipo);
      if (c.famosa) juego.famosaVino = true;
      if (c.novio) juego.novioVino = true;
      juego.forzarTipo = null;
      c.lugar = lugar;
      c.llegaEn = SEG_CAMINAR;
      juego.clientes.push(c);
      juego.proximaLlegada = intervaloLlegada();
      emitir('cambio');
    } else {
      juego.proximaLlegada = 3; // está lleno: reintenta en un rato
    }
  }

  // Cada cliente
  let cambio = false;
  for (const c of juego.clientes) {
    if (c.estado === 'llegando') {
      c.llegaEn -= dt;
      if (c.llegaEn <= 0) { c.estado = 'pidiendo'; sonidos.campana(); cambio = true; }
    } else if (c.estado === 'pidiendo' || c.estado === 'esperando') {
      c.paciencia -= dt;
      if (c.paciencia <= 0) {
        c.estado = 'enojado';
        c.salidaEn = SEG_DESPEDIDA;
        actualizar((e) => {
          e.hoy.perdidos += 1;
          e.hoy.racha = 0;
          if (e.sinfin) { perderVida(e); return; }
          e.reputacion = limitar(e.reputacion - (c.famosa ? 0.4 : 0.1));
          guardarResena(e, c, { estrellas: 1, pct: 0, texto: alAzar(ABANDONO), emocion: 'furioso', partes: null });
        });
        emitir('seVa', c);
        cambio = true;
      }
    } else if (c.salidaEn !== undefined) {
      c.salidaEn -= dt;
      if (c.salidaEn <= -SEG_CAMINAR) { c.borrar = true; cambio = true; }
    }
  }
  if (juego.clientes.some((c) => c.borrar)) juego.clientes = juego.clientes.filter((c) => !c.borrar);
  if (cambio) emitir('cambio');

  acumTic += dt;
  if (acumTic >= 0.25) { acumTic = 0; emitir('tic'); }

  // Fin del día: ya es hora de cerrar y no queda nadie
  if (cerrando && juego.clientes.length === 0) {
    juego.abierto = false;
    if (juego.red) { emitir('cambio'); emitir('finCoop', { ...estado().hoy }); return; }
    if (estado().duelo) { emitir('cambio'); emitir('finDuelo', { ...estado().duelo, ganado: estado().hoy.ganado }); return; }
    let logros = [];
    actualizar((e) => {
      e.records.mejorDia = Math.max(e.records.mejorDia, e.hoy.ganado - e.hoy.insumos);
      logros = revisarLogros(e, { momento: 'finDia' });
      e.hoy.logros.push(...logros.map((l) => l.id));
    });
    if (logros.length) emitir('logros', logros);
    emitir('finDia');
    emitir('cambio');
  }
}

/** Co-op, teléfono del invitado: los clientes los mueve el anfitrión; aquí
 *  solo baja la paciencia entre una actualización y otra (para las barras). */
function cicloInvitado(dt) {
  for (const c of juego.clientes) {
    if (c.estado === 'pidiendo' || c.estado === 'esperando') c.paciencia = Math.max(0.01, c.paciencia - dt);
  }
  acumTic += dt;
  if (acumTic >= 0.25) { acumTic = 0; emitir('tic'); }
}

requestAnimationFrame(ciclo);
