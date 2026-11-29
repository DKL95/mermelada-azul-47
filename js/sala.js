/* ============================================================
   sala.js — jugar con amigos: salas e invitaciones.

   - Crear sala: se elige el modo (co-op, duelo de dinero o duelo
     de puntos) y sale un código de 5 letras para compartir.
   - Unirme con código.
   - Invitar desde la tabla en línea: en el mini perfil de alguien
     que está conectado y libre sale "Invitar a jugar".
   - Si te invitan, sale una ventana para aceptar o rechazar
     (si estás atendiendo tu crepería, se le avisa que estás ocupado).

   Una sala es un canal de enlinea.js: quien la crea es el
   anfitrión y caben dos jugadores.

   Uso:
     import { abrirMultijugador, invitar } from './sala.js';
   ============================================================ */
import { CONFIG } from './config.js';
import { estado } from './state.js';
import { mostrarModal, aviso, cerrarModal } from './ui.js';
import { sonidos } from './audio.js';
import { t } from './idioma.js';
import { idJugador, nombreJugador, tieneNombre, pedirNombre, miPersonaje, abrirRanking, limpiarNombre } from './ranking.js';
import {
  canal, iniciarEnLinea, estoyLibre, ponerOcupadoPorSala, mandarAlVestibulo,
  alInvitar, alResponder, alCancelar, estadoDe,
} from './enlinea.js';

const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para no confundirse
const LARGO_CODIGO = 5;
const ESPERA_ANFITRION_MS = 3500;  // al unirse con código: si nadie contesta, la sala no existe
const VIGENCIA_INVITACION_MS = 60000;

export const MODOS = {
  coop: {
    emoji: '🤝', nombre: () => t('Co-op'),
    descripcion: () => t('Atienden juntos una sola crepería. Caben hasta 5 clientes y la ganancia se reparte a la mitad.'),
  },
  dinero: {
    emoji: '💰', nombre: () => t('Duelo de dinero'),
    descripcion: () => t('Cada quien en su crepería, con los mismos clientes. Gana quien junte más dinero.'),
  },
  puntos: {
    emoji: '⭐', nombre: () => t('Duelo de puntos'),
    descripcion: () => t('Cada quien en su crepería, con los mismos clientes. Gana quien haga mejores crepas.'),
  },
};
const modoValido = (m) => (Object.hasOwn(MODOS, m) ? m : null);

const escapar = (texto) => String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const limpiarCodigo = (texto) => String(texto || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, LARGO_CODIGO);
const codigoValido = (c) => c.length === LARGO_CODIGO && [...c].every((l) => LETRAS.includes(l));

function nuevoCodigo() {
  const azar = crypto.getRandomValues(new Uint8Array(LARGO_CODIGO));
  return [...azar].map((n) => LETRAS[n % LETRAS.length]).join('');
}

// ---------- Antes de jugar ----------

/** Revisa que tenga nombre y la crepería cerrada. */
async function puedeJugar() {
  if (!CONFIG.tablaEnLinea) return false;
  if (!navigator.onLine) { aviso(`📶 ${t('Necesitas internet para jugar con amigos')}`); return false; }
  if (!tieneNombre() && !(await pedirNombre())) return false;
  iniciarEnLinea();
  if (!estoyLibre()) { aviso(t('Cierra tu crepería para jugar con amigos')); return false; }
  return true;
}

// ---------- Menú ----------

/** Menú de "Jugar con amigos" (desde la ventanilla). */
export async function abrirMultijugador() {
  sonidos.click();
  if (!(await puedeJugar())) return;
  const cont = document.createElement('div');
  cont.className = 'menu-amigos';
  cont.innerHTML = `
    <p class="menu-nota">${t('Juega en tiempo real con alguien más, cada quien en su teléfono.')}</p>
    <button class="opcion-amigos" data-a="crear"><span>🏠</span><b>${t('Crear sala')}<small>${t('Elige el modo y comparte el código')}</small></b></button>
    <button class="opcion-amigos" data-a="unirme"><span>🔑</span><b>${t('Unirme con código')}<small>${t('Si alguien ya creó una sala')}</small></b></button>
    <button class="opcion-amigos" data-a="tabla"><span>🏆</span><b>${t('Invitar a alguien de la tabla')}<small>${t('Toca a un jugador conectado 🟢 para invitarlo')}</small></b></button>`;
  const promesa = mostrarModal({ titulo: `👫 ${t('Jugar con amigos')}`, contenido: cont, botones: [{ texto: t('Cerrar'), valor: null }] });
  cont.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
    sonidos.click();
    cerrarModal();
    if (b.dataset.a === 'crear') elegirModo().then((modo) => modo && crearSala(modo));
    if (b.dataset.a === 'unirme') pedirCodigo();
    if (b.dataset.a === 'tabla') abrirRanking();
  }));
  await promesa;
}

/** Ventana para elegir el modo. Devuelve 'coop' | 'dinero' | 'puntos' | null. */
function elegirModo(titulo = t('¿A qué quieren jugar?')) {
  const cont = document.createElement('div');
  cont.className = 'menu-amigos';
  cont.innerHTML = Object.entries(MODOS).map(([id, m]) => `
    <button class="opcion-amigos" data-modo="${id}"><span>${m.emoji}</span><b>${m.nombre()}<small>${m.descripcion()}</small></b></button>`).join('');
  let elegido = null;
  const promesa = mostrarModal({ titulo, contenido: cont, botones: [{ texto: t('Cancelar'), valor: null }] });
  cont.querySelectorAll('[data-modo]').forEach((b) => b.addEventListener('click', () => {
    sonidos.click();
    elegido = b.dataset.modo;
    cerrarModal();
  }));
  return promesa.then(() => elegido);
}

async function pedirCodigo() {
  const cont = document.createElement('div');
  cont.innerHTML = `
    <p style="text-align:center">${t('Escribe el código de la sala')}</p>
    <input class="campo-nombre campo-codigo" type="text" maxlength="${LARGO_CODIGO}" autocomplete="off" autocapitalize="characters"
      spellcheck="false" enterkeyhint="go" placeholder="ABCDE" aria-label="${t('Código de la sala')}">`;
  const campo = cont.querySelector('input');
  campo.addEventListener('input', () => { campo.value = limpiarCodigo(campo.value); });
  const promesa = mostrarModal({
    titulo: `🔑 ${t('Unirme con código')}`,
    contenido: cont,
    botones: [
      { texto: t('Cancelar'), valor: null },
      { texto: t('Entrar'), clase: 'btn-primario', valor: 'ok',
        alTocar: () => { if (codigoValido(campo.value)) return true; aviso(t('El código tiene 5 letras')); return false; } },
    ],
  });
  campo.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') cont.closest('.modal').querySelector('.btn-primario').click(); });
  setTimeout(() => campo.focus(), 50);
  if ((await promesa) === 'ok') unirse(limpiarCodigo(campo.value));
}

// ---------- La sala ----------

let sala = null; // la sala en la que está (solo una a la vez)

class Sala {
  constructor(codigo, { anfitrion, modo = null, invitado = null }) {
    this.codigo = codigo;
    this.anfitrion = anfitrion;
    this.modo = modo;
    this.invitado = invitado;    // { id, nombre } a quien se invitó (si fue por invitación)
    this.rechazo = null;         // si el invitado dijo que no
    this.cerrada = false;
    this.canal = canal(`sala-${codigo}`);
    this.canal.rastrear(this.misDatos());
    ponerOcupadoPorSala(true);
  }

  misDatos() {
    return { nombre: nombreJugador(), personaje: miPersonaje(), anfitrion: this.anfitrion, ...(this.anfitrion ? { modo: this.modo } : {}) };
  }

  /** Los dos jugadores: [anfitrión, invitado] (los que falten, null). */
  jugadores() {
    const todos = [...this.canal.presenciaActual()].map(([id, d]) => ({ id, ...d }));
    const yo = { id: idJugador(), ...this.misDatos() };
    const otros = todos.filter((j) => j.id !== yo.id);
    const anfitrion = this.anfitrion ? yo : otros.find((j) => j.anfitrion) || null;
    const invitado = this.anfitrion ? otros.find((j) => !j.anfitrion) || null : yo;
    return [anfitrion, invitado];
  }

  completa() { return this.jugadores().every(Boolean); }

  salir() {
    if (this.cerrada) return;
    this.cerrada = true;
    // Si la invitación seguía pendiente, se cancela
    if (this.anfitrion && this.invitado && !this.jugadores()[1]) {
      mandarAlVestibulo('cancelar', { para: this.invitado.id, codigo: this.codigo });
    }
    this.canal.salir();
    if (sala === this) sala = null;
    ponerOcupadoPorSala(false);
  }
}

/** Crea una sala nueva (y si se invita a alguien, le manda la invitación). */
async function crearSala(modo, { invitado = null } = {}) {
  if (sala) sala.salir();
  sala = new Sala(nuevoCodigo(), { anfitrion: true, modo, invitado });
  if (invitado) {
    const s = sala;
    if (!(await s.canal.listo())) { aviso(`📶 ${t('No se pudo conectar. Revisa tu internet.')}`); s.salir(); return; }
    mandarAlVestibulo('invitar', {
      para: invitado.id, codigo: s.codigo, modo,
      de: { id: idJugador(), nombre: nombreJugador() },
    });
  }
  mostrarSala();
}

/** Entra a una sala que ya existe. */
async function unirse(codigo) {
  if (sala) sala.salir();
  const s = (sala = new Sala(codigo, { anfitrion: false }));
  aviso(`${t('Buscando la sala…')} 🔎`);
  if (!(await s.canal.listo())) { aviso(`📶 ${t('No se pudo conectar. Revisa tu internet.')}`); s.salir(); return; }
  // La lista de quién está llega justo después de entrar
  const hayAnfitrion = () => [...s.canal.presenciaActual()].some(([id, d]) => id !== idJugador() && d.anfitrion);
  const inicio = Date.now();
  while (!hayAnfitrion() && Date.now() - inicio < ESPERA_ANFITRION_MS && !s.cerrada) await new Promise((r) => setTimeout(r, 150));
  if (s.cerrada) return;
  if (!hayAnfitrion()) { aviso(t('No encontramos esa sala')); s.salir(); return; }
  const otros = [...s.canal.presenciaActual().keys()].filter((id) => id !== idJugador());
  if (otros.length >= 2) { aviso(t('Esa sala ya está llena')); s.salir(); return; }
  const anfitrion = [...s.canal.presenciaActual().values()].find((d) => d.anfitrion);
  s.modo = modoValido(anfitrion?.modo) || 'coop';
  sonidos.campana();
  mostrarSala();
}

function tarjetaJugador(j, caritaDesdeTabla, esperando) {
  if (!j) {
    return `<div class="sala-jugador vacio"><span class="ranking-cara sin-cara">?</span>
      <b>${esperando}<span class="puntos-espera"><i>.</i><i>.</i><i>.</i></span></b></div>`;
  }
  const nombre = limpiarNombre(j.nombre || '') || '?';
  const cara = (j.personaje && caritaDesdeTabla(j.personaje)) || '';
  return `<div class="sala-jugador ${j.id === idJugador() ? 'yo' : ''}">
    ${cara ? `<span class="ranking-cara">${cara}</span>` : `<span class="ranking-cara sin-cara">${escapar(Array.from(nombre)[0])}</span>`}
    <b>${escapar(nombre)}${j.anfitrion ? ' 👑' : ''}</b>
    <small>${j.id === idJugador() ? t('Tú') : j.anfitrion ? t('Anfitrión') : t('Invitado')}</small>
  </div>`;
}

/** La ventana de la sala (se va actualizando sola mientras está abierta). */
async function mostrarSala() {
  const s = sala;
  if (!s) return;
  const { caritaDesdeTabla } = await import('./personaje.js');
  if (s.cerrada) return;
  const m = MODOS[s.modo] || MODOS.coop;
  const cont = document.createElement('div');
  cont.className = 'sala';
  cont.innerHTML = `
    <div class="sala-modo"><span>${m.emoji}</span><b>${m.nombre()}<small>${m.descripcion()}</small></b></div>
    <div class="sala-codigo">
      <span>${t('Código de la sala')}</span>
      <b>${s.codigo}</b>
      <button class="btn btn-secundario" id="sala-compartir">📤 ${t('Compartir')}</button>
    </div>
    <div class="sala-jugadores"></div>
    <p class="sala-estado"></p>`;
  const lista = cont.querySelector('.sala-jugadores');
  const estadoTxt = cont.querySelector('.sala-estado');
  let botonEmpezar = null;
  let habiaOtro = false;

  const pintar = () => {
    if (s.cerrada || !cont.isConnected) return;
    const [anf, inv] = s.jugadores();
    const nombreInvitado = s.invitado ? escapar(limpiarNombre(s.invitado.nombre) || '?') : '';
    const esperando = s.invitado && !s.rechazo ? t('Esperando a {nombre}', { nombre: nombreInvitado }) : t('Esperando');
    lista.innerHTML = tarjetaJugador(anf, caritaDesdeTabla, t('Esperando')) + '<span class="sala-vs">' + (s.modo === 'coop' ? '🤝' : '⚔️') + '</span>'
      + tarjetaJugador(inv, caritaDesdeTabla, esperando);
    const completa = Boolean(anf && inv);
    if (s.rechazo && !completa) estadoTxt.textContent = s.rechazo;
    else if (!completa) estadoTxt.textContent = s.anfitrion ? t('Comparte el código o espera a que acepte tu invitación.') : t('Esperando…');
    else estadoTxt.textContent = s.anfitrion ? t('¡Ya están los dos! Toca «Empezar».') : t('Esperando a que el anfitrión empiece…');
    if (botonEmpezar) botonEmpezar.disabled = !completa;
    // Si se fue el otro jugador
    if (habiaOtro && !completa && s.canal.unido) {
      const otro = s.anfitrion ? t('El otro jugador') : t('El anfitrión');
      aviso(`👋 ${t('{nombre} salió de la sala', { nombre: otro })}`);
      if (!s.anfitrion) { s.salir(); cerrarModal({ forzar: true }); }
    }
    if (completa && !habiaOtro) sonidos.campana();
    habiaOtro = completa;
  };
  s.canal.alPresencia(pintar);
  s.alRechazo = pintar;
  // El anfitrión empieza la partida
  s.canal.on('empezar', (d) => {
    if (s.anfitrion || s.cerrada) return;
    s.modo = modoValido(d?.modo) || s.modo;
    s.dia = Number(d?.dia) || 1;
    s.empezo = true;
    cerrarModal({ forzar: true });
  });

  cont.querySelector('#sala-compartir').addEventListener('click', async () => {
    sonidos.click();
    const texto = t('¡Juega conmigo en {juego}! Código de sala: {codigo}', { juego: document.title, codigo: s.codigo });
    try {
      if (navigator.share) { await navigator.share({ text: texto }); return; }
    } catch (err) { if (err?.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(s.codigo); aviso(`📋 ${t('Código copiado')}`); } catch { aviso(s.codigo); }
  });

  const botones = [{ texto: t('Salir'), valor: 'salir' }];
  if (s.anfitrion) {
    botones.push({ texto: `${t('Empezar')} ▶️`, clase: 'btn-primario', valor: 'empezar', alTocar: () => {
      if (!s.completa()) { aviso(t('Falta el otro jugador')); return false; }
      s.dia = estado().dia; // se juega con el día del anfitrión
      s.canal.enviar('empezar', { modo: s.modo, dia: s.dia });
      s.empezo = true;
      return true;
    } });
  }
  const promesa = mostrarModal({ titulo: `👫 ${t('Sala')}`, contenido: cont, botones, cerrarAlTocarFuera: false });
  if (s.anfitrion) {
    botonEmpezar = cont.closest('.modal')?.querySelector('.btn-primario') || null;
  }
  pintar();
  await promesa;
  if (s.empezo) return empezarPartida(s);
  if (!s.cerrada) s.salir();
}

/** Ya están los dos y el anfitrión tocó «Empezar». */
async function empezarPartida(s) {
  if (s.modo === 'coop') {
    const { iniciarCoop } = await import('./coop.js');
    iniciarCoop(s, { dia: s.dia });
    return;
  }
  // Los duelos llegan en la siguiente fase; por ahora solo se confirma que se conectaron.
  const m = MODOS[s.modo] || MODOS.coop;
  s.salir();
  await mostrarModal({
    titulo: `${m.emoji} ${m.nombre()}`,
    contenido: `<p style="text-align:center">${t('¡Se conectaron los dos! 🎉 El juego en pareja llega en la siguiente actualización.')}</p>`,
    botones: [{ texto: t('¡Va!'), clase: 'btn-primario' }],
  });
}

// ---------- Invitaciones ----------

/** Desde el mini perfil de la tabla: invita a ese jugador. */
export async function invitar({ id, nombre }) {
  if (!(await puedeJugar())) return;
  const otro = estadoDe(id);
  if (!otro) { aviso(t('{nombre} ya no está conectado', { nombre: limpiarNombre(nombre) })); return; }
  if (!otro.libre) { aviso(t('{nombre} no está disponible ahorita', { nombre: limpiarNombre(nombre) })); return; }
  const modo = await elegirModo(t('¿A qué quieres invitar a {nombre}?', { nombre: limpiarNombre(nombre) }));
  if (modo) crearSala(modo, { invitado: { id, nombre: limpiarNombre(nombre) } });
}

let invitacionAbierta = null; // { codigo, cerrar }

alInvitar((d) => {
  const codigo = limpiarCodigo(d.codigo);
  const modo = modoValido(d.modo);
  const nombre = limpiarNombre(d.de?.nombre || '') || '?';
  const responder = (acepta, motivo) => mandarAlVestibulo('respuesta', { para: d.de.id, codigo, acepta, motivo, nombre: nombreJugador() });
  if (!codigoValido(codigo) || !modo) return;
  if (!estoyLibre() || invitacionAbierta) { responder(false, 'ocupado'); return; }

  const m = MODOS[modo];
  const cont = document.createElement('div');
  cont.className = 'sala';
  cont.innerHTML = `
    <p style="text-align:center"><b>${escapar(nombre)}</b> ${t('te invita a jugar')}</p>
    <div class="sala-modo"><span>${m.emoji}</span><b>${m.nombre()}<small>${m.descripcion()}</small></b></div>`;
  sonidos.campana();
  let vencio = false;
  const reloj = setTimeout(() => { vencio = true; cerrarModal(); }, VIGENCIA_INVITACION_MS);
  invitacionAbierta = { codigo, cerrar: () => { vencio = true; cerrarModal(); } };
  mostrarModal({
    titulo: `🎮 ${t('¡Te invitan a jugar!')}`,
    contenido: cont,
    botones: [{ texto: t('Ahora no'), valor: 'no' }, { texto: `${t('Aceptar')} ✅`, clase: 'btn-primario', valor: 'si' }],
  }).then((r) => {
    clearTimeout(reloj);
    invitacionAbierta = null;
    if (vencio) return;
    if (r === 'si' && estoyLibre()) { responder(true); unirse(codigo); } else responder(false);
  });
});

// El anfitrión canceló (salió de la sala antes de que aceptaras)
alCancelar((d) => {
  if (!invitacionAbierta || invitacionAbierta.codigo !== limpiarCodigo(d.codigo)) return;
  invitacionAbierta.cerrar();
  aviso(t('La invitación se canceló'));
});

// La respuesta de a quien invitaste
alResponder((d) => {
  const s = sala;
  if (!s?.anfitrion || s.cerrada || s.codigo !== limpiarCodigo(d.codigo) || d.acepta) return;
  const nombre = limpiarNombre(d.nombre || s.invitado?.nombre || '') || '?';
  s.rechazo = d.motivo === 'ocupado'
    ? t('{nombre} no está disponible ahorita. Inténtalo en un rato o comparte el código.', { nombre })
    : t('{nombre} no puede jugar ahorita.', { nombre });
  aviso(s.rechazo);
  s.alRechazo?.();
});
