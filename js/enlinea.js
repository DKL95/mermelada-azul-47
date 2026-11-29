/* ============================================================
   enlinea.js — conexión en tiempo real (Supabase Realtime).

   Sin librerías: habla directo con el WebSocket de Supabase
   (protocolo Phoenix). No guarda nada en la base: solo pasa
   mensajes entre teléfonos y sabe quién está conectado.

   - Vestíbulo: todos los que tienen nombre en la tabla entran aquí.
     Sirve para saber quién está en línea (y si está libre para
     jugar) y para mandar invitaciones.
   - Canales de sala: los abre sala.js (uno por código de sala).

   Uso:
     import { canal, enLinea, estadoDe, alCambiarEnLinea, alInvitar, mandarAlVestibulo } from './enlinea.js';
     const c = canal('sala-ABCDE', { clave: miId });   // entra a un canal
     c.on('empezar', (datos) => …);  c.enviar('empezar', {…});
     c.rastrear({ nombre }); c.alPresencia((mapa) => …); c.salir();
   ============================================================ */
import { CONFIG } from './config.js';
import { idJugador, nombreJugador, tieneNombre } from './ranking.js';
import { juego, on } from './turno.js';
import { estado, enModoTemporal } from './state.js';

const LATIDO_MS = 25000;
const PREFIJO = 'creepy-'; // para no chocar con otros juegos del mismo proyecto
const VESTIBULO = 'vestibulo';

const activa = () => Boolean(CONFIG.tablaEnLinea?.url && CONFIG.tablaEnLinea?.clave && typeof WebSocket !== 'undefined');

// ---------- WebSocket ----------

let ws = null;
let conectado = false;
let ref = 0;
let latido = 0;
let espera = 0;     // reintento pendiente
let reintentos = 0;
const canales = new Map(); // topic → Canal

const nuevoRef = () => String(++ref);

function conectar() {
  if (!activa() || ws || !navigator.onLine) return;
  clearTimeout(espera);
  const { url, clave } = CONFIG.tablaEnLinea;
  const direccion = `${url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(clave)}&vsn=1.0.0`;
  try { ws = new WebSocket(direccion); } catch { ws = null; return reintentar(); }

  ws.onopen = () => {
    conectado = true;
    reintentos = 0;
    clearInterval(latido);
    latido = setInterval(() => mandar({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: nuevoRef() }), LATIDO_MS);
    for (const c of canales.values()) c._unir();
  };
  ws.onmessage = (m) => {
    let d;
    try { d = JSON.parse(m.data); } catch { return; }
    canales.get(d.topic)?._recibir(d);
  };
  ws.onclose = () => {
    conectado = false;
    ws = null;
    clearInterval(latido);
    for (const c of canales.values()) c._desconectado();
    reintentar();
  };
  ws.onerror = () => { /* le sigue onclose */ };
}

function reintentar() {
  clearTimeout(espera);
  if (!canales.size) return; // nadie la necesita
  espera = setTimeout(conectar, Math.min(30000, 1000 * 2 ** reintentos++));
}

function mandar(msg) {
  if (!conectado || ws?.readyState !== 1) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

// Al volver la conexión o al regresar a la app, se reconecta de inmediato
window.addEventListener('online', () => { reintentos = 0; conectar(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reintentos = 0; conectar(); } });

// ---------- Canales ----------

class Canal {
  constructor(nombre, { clave }) {
    this.topic = `realtime:${PREFIJO}${nombre}`;
    this.clave = clave;            // con esta clave sale en la presencia
    this.unido = false;
    this.joinRef = null;
    this.rastreo = null;           // lo que se manda a la presencia
    this.oyentes = {};
    this.presencias = new Map();   // clave → [metas]
    this.oyentesPresencia = [];
    this.alUnirse = [];
  }

  _unir() {
    if (!conectado) return;
    this.joinRef = nuevoRef();
    mandar({
      topic: this.topic, event: 'phx_join', ref: this.joinRef, join_ref: this.joinRef,
      payload: { config: { broadcast: { self: false, ack: false }, presence: { key: this.clave }, private: false } },
    });
  }

  _desconectado() {
    this.unido = false;
    this.presencias.clear();
    this._avisarPresencia();
  }

  _recibir(d) {
    if (d.event === 'phx_reply' && d.ref === this.joinRef) {
      if (d.payload?.status !== 'ok') return setTimeout(() => this._unir(), 3000);
      this.unido = true;
      if (this.rastreo) this._mandarRastreo();
      this.alUnirse.splice(0).forEach((fn) => fn());
      return;
    }
    if (d.join_ref && d.join_ref !== this.joinRef) return; // de una unión anterior
    if (d.event === 'phx_error' || d.event === 'phx_close') {
      this.unido = false;
      if (canales.has(this.topic)) setTimeout(() => this._unir(), 2000);
      return;
    }
    if (d.event === 'broadcast') {
      const { event, payload } = d.payload || {};
      (this.oyentes[event] || []).forEach((fn) => fn(payload || {}));
      return;
    }
    if (d.event === 'presence_state') {
      this.presencias = new Map(Object.entries(d.payload || {}).map(([k, v]) => [k, v.metas || []]));
      this._avisarPresencia();
      return;
    }
    if (d.event === 'presence_diff') {
      const { joins = {}, leaves = {} } = d.payload || {};
      for (const [k, v] of Object.entries(leaves)) {
        const fuera = new Set((v.metas || []).map((m) => m.phx_ref));
        const quedan = (this.presencias.get(k) || []).filter((m) => !fuera.has(m.phx_ref));
        if (quedan.length) this.presencias.set(k, quedan); else this.presencias.delete(k);
      }
      for (const [k, v] of Object.entries(joins)) {
        const viejas = (this.presencias.get(k) || []).filter((m) => !(v.metas || []).some((n) => n.phx_ref === m.phx_ref));
        this.presencias.set(k, [...viejas, ...(v.metas || [])]);
      }
      this._avisarPresencia();
    }
  }

  _mandarRastreo() {
    mandar({ topic: this.topic, event: 'presence', ref: nuevoRef(), join_ref: this.joinRef,
      payload: { type: 'presence', event: 'track', payload: this.rastreo } });
  }

  _avisarPresencia() {
    const mapa = this.presenciaActual();
    this.oyentesPresencia.forEach((fn) => fn(mapa));
  }

  /** Quién está en el canal: Map clave → datos (los más nuevos de esa clave). */
  presenciaActual() {
    return new Map([...this.presencias].map(([k, metas]) => [k, metas[metas.length - 1]]));
  }

  /** Avisa cada vez que alguien entra, sale o cambia sus datos. */
  alPresencia(fn) { this.oyentesPresencia.push(fn); }

  /** Sale en la presencia con estos datos (o los cambia). */
  rastrear(datos) {
    this.rastreo = datos;
    if (this.unido) this._mandarRastreo();
  }

  on(evento, fn) { (this.oyentes[evento] ||= []).push(fn); }

  /** Manda un mensaje a todos los del canal (menos a uno mismo). Devuelve false si no hay conexión. */
  enviar(evento, datos) {
    if (!this.unido) return false;
    return mandar({ topic: this.topic, event: 'broadcast', ref: nuevoRef(), join_ref: this.joinRef,
      payload: { type: 'broadcast', event: evento, payload: datos } });
  }

  /** Espera a estar dentro del canal (o se rinde después de ms). */
  listo(ms = 8000) {
    if (this.unido) return Promise.resolve(true);
    return new Promise((resolver) => {
      const reloj = setTimeout(() => resolver(false), ms);
      this.alUnirse.push(() => { clearTimeout(reloj); resolver(true); });
    });
  }

  salir() {
    if (this.unido) mandar({ topic: this.topic, event: 'phx_leave', payload: {}, ref: nuevoRef(), join_ref: this.joinRef });
    this.unido = false;
    canales.delete(this.topic);
    if (!canales.size) { clearTimeout(espera); ws?.close(); }
  }
}

/** Entra a un canal (si ya estaba dentro, devuelve el mismo). */
export function canal(nombre, { clave = idJugador() } = {}) {
  const topic = `realtime:${PREFIJO}${nombre}`;
  if (canales.has(topic)) return canales.get(topic);
  const c = new Canal(nombre, { clave });
  canales.set(topic, c);
  if (conectado) c._unir(); else conectar();
  return c;
}

export const hayConexion = () => conectado;

// ---------- Vestíbulo: quién está en línea ----------

let vestibulo = null;
let ocupadoPorSala = false; // lo pone sala.js mientras está en una sala
const oyentesEnLinea = [];
const oyentesInvitacion = [];

/** ¿Puede aceptar una invitación ahorita? (con la crepería cerrada y sin otra partida) */
export function estoyLibre() {
  return !juego.abierto && !enModoTemporal() && estado().tutorialVisto && !ocupadoPorSala;
}

function datosPresencia() {
  return { nombre: nombreJugador(), libre: estoyLibre() };
}

let ultimoRastreo = '';
function actualizarPresencia() {
  if (!vestibulo) return;
  const datos = datosPresencia();
  const firma = JSON.stringify(datos);
  if (firma === ultimoRastreo) return;
  ultimoRastreo = firma;
  vestibulo.rastrear(datos);
}

/** Entra al vestíbulo (si tiene nombre en la tabla). */
export function iniciarEnLinea() {
  if (!activa() || !tieneNombre() || vestibulo) return;
  vestibulo = canal(VESTIBULO);
  vestibulo.alPresencia(() => oyentesEnLinea.forEach((fn) => fn()));
  vestibulo.on('invitar', (d) => {
    if (d?.para !== idJugador() || !d.de?.id || d.de.id === idJugador()) return;
    oyentesInvitacion.forEach((fn) => fn(d));
  });
  vestibulo.on('respuesta', (d) => { if (d?.para === idJugador()) oyentesRespuesta.forEach((fn) => fn(d)); });
  vestibulo.on('cancelar', (d) => { if (d?.para === idJugador()) oyentesCancelar.forEach((fn) => fn(d)); });
  ultimoRastreo = '';
  actualizarPresencia();
}

/** null = no está en línea; si sí: { nombre, libre }. */
export function estadoDe(id) {
  if (!vestibulo || id === idJugador()) return null;
  return vestibulo.presenciaActual().get(id) || null;
}
export const enLinea = (id) => Boolean(estadoDe(id));

/** Cuántos están conectados ahorita (sin contarte). */
export function cuantosEnLinea() {
  if (!vestibulo) return 0;
  return [...vestibulo.presenciaActual().keys()].filter((k) => k !== idJugador()).length;
}

export function alCambiarEnLinea(fn) { oyentesEnLinea.push(fn); }
export function alInvitar(fn) { oyentesInvitacion.push(fn); }
const oyentesRespuesta = [];
const oyentesCancelar = [];
export function alResponder(fn) { oyentesRespuesta.push(fn); }
export function alCancelar(fn) { oyentesCancelar.push(fn); }

/** Manda un mensaje por el vestíbulo (invitar / responder / cancelar). */
export function mandarAlVestibulo(evento, datos) {
  return vestibulo?.enviar(evento, datos) ?? false;
}

export function ponerOcupadoPorSala(valor) {
  ocupadoPorSala = valor;
  actualizarPresencia();
}

// Cuando abre o cierra la crepería (o entra al sin fin) cambia si está libre
on('cambio', actualizarPresencia);
// Al poner o cambiar su nombre
window.addEventListener('jugador:nombre', () => { if (vestibulo) actualizarPresencia(); else iniciarEnLinea(); });
