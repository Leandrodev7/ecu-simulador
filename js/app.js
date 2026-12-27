/* ECU Simulator — ponte de interface para o firmware C em WebAssembly.
 * Toda leitura de estado e todo resultado de cenário vem de ecu_sim.wasm.
 * Nenhum valor de motor e fabricado em JavaScript.
 */
(() => {
  'use strict';

  const CMD = Object.freeze({
    START: 0, STOP: 1, ACCEL: 2, DECEL: 3, SET_RPM: 4,
    FAULT_CKP_DROP: 5, FAULT_CKP_NOISE: 6, FAULT_CMP_DROP: 7,
    FAULT_CMP_NOISE: 8, FAULT_CMP_PHASE: 9, CLEAR_FAULTS: 10,
    RESET: 11, SET_MAP: 12, SET_IAT: 13
  });
  const DWELL_LABELS = ['DESCARREGADO', 'CARREGANDO', 'PRONTO', 'ABORTADO'];
  const COIL_LABELS = {
    FAISCA: 'FAÍSCA', CARREGANDO: 'CARREGANDO',
    ARMADO: 'ARMADO', DESCARREGADO: 'DESCARREGADO'
  };

  const $ = (id) => document.getElementById(id);
  const el = (id) => $(id);
  let api = null;
  let paused = false;
  let lastFrame = 0;
  let lastScenario = null;
  let lastState = null;

  function setStatus(text, cls) {
    const node = el('wasm_status');
    node.textContent = text;
    node.className = 'badge ' + cls;
  }
  function fatal(msg) {
    const box = el('fatal');
    box.hidden = false;
    box.textContent = 'Falha ao carregar o WebAssembly do firmware: ' + msg;
    setStatus('WASM: FALHA', 'badge-err');
    console.error('[ECU Simulator]', msg);
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function readJson(fn, ...args) {
    const len = fn(...args);
    if (!len) throw new Error('buffer JSON insuficiente');
    const ptr = api.ecu_json_buffer_ptr();
    return JSON.parse(new TextDecoder().decode(new Uint8Array(api.memory.buffer, ptr, len)));
  }
  const getState = () => readJson(api.ecu_state_json_default);
  const getScenarios = () => readJson(api.ecu_scenarios_list_default);
  const runScenario = (id) => readJson(api.ecu_scenario_json_default, id);
  const command = (cmd, value = 0) => api.ecu_command(cmd, value);
  const advance = (us) => {
    let left = Math.max(0, Math.floor(us));
    while (left > 0) {
      const chunk = Math.min(left, 100000);
      api.ecu_advance(chunk);
      left -= chunk;
    }
  };

  function fitCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  function drawScope(wave) {
    const { ctx, w, h } = fitCanvas(el('scope'));
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b131d';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#1b2a3c';
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const x = (w * i) / 8;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    const rows = [
      { label: 'CKP', high: h * 0.12, low: h * 0.24, color: '#4fd1ff', idx: 1 },
      { label: 'CMP', high: h * 0.36, low: h * 0.48, color: '#c792ff', idx: 2 },
      { label: 'BOBINA', high: h * 0.60, low: h * 0.72, color: '#ffc25c', idx: 3 },
      { label: 'FAÍSCA', high: h * 0.82, low: h * 0.94, color: '#ff6b6b', idx: 4 }
    ];
    ctx.strokeStyle = '#24374d';
    ctx.beginPath();
    for (const r of rows) {
      const ym = (r.high + r.low) / 2;
      ctx.moveTo(0, ym); ctx.lineTo(w, ym);
    }
    ctx.stroke();

    ctx.fillStyle = '#6f89a6';
    ctx.font = '10px ui-monospace, Consolas, monospace';
    for (const r of rows) ctx.fillText(r.label, 6, r.high - 5);

    if (!wave || wave.length < 2) return;
    const n = Math.min(wave.length, 120);
    const start = wave.length - n;
    const t0 = wave[start][0];
    const t1 = wave[wave.length - 1][0];
    const span = Math.max(1, t1 - t0);
    const xOf = (t) => ((t - t0) / span) * (w - 12) + 6;

    function trace(idx, yHigh, yLow, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let prevX = xOf(wave[start][0]);
      let prevY = wave[start][idx] ? yHigh : yLow;
      ctx.moveTo(prevX, prevY);
      for (let i = start + 1; i < wave.length; i++) {
        const x = xOf(wave[i][0]);
        const y = wave[i][idx] ? yHigh : yLow;
        ctx.lineTo(x, prevY);
        ctx.lineTo(x, y);
        prevX = x; prevY = y;
      }
      ctx.lineTo(w - 6, prevY);
      ctx.stroke();
    }
    for (const r of rows) trace(r.idx, r.high, r.low, r.color);
  }

  function drawAngle(angle, valid) {
    const { ctx, w, h } = fitCanvas(el('angle'));
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2 + 8, r = Math.min(w, h) * 0.38;
    const start = -Math.PI / 2;

    ctx.lineWidth = 8;
    ctx.strokeStyle = '#1e2d40';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    if (valid) {
      ctx.strokeStyle = '#3ddc97';
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, start + (angle / 720) * Math.PI * 2);
      ctx.stroke();
    }

    const labels = ['0° C1', '180° C3', '360° C2', '540° C4'];
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#8aa2be';
    for (let i = 0; i < 4; i++) {
      const a = start + (i / 4) * Math.PI * 2;
      const x1 = cx + Math.cos(a) * (r - 8), y1 = cy + Math.sin(a) * (r - 8);
      const x2 = cx + Math.cos(a) * (r + 8), y2 = cy + Math.sin(a) * (r + 8);
      ctx.strokeStyle = '#4a617d';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(labels[i], cx + Math.cos(a) * (r + 22), cy + Math.sin(a) * (r + 22) + 3);
    }
    ctx.textAlign = 'center';
    const a = valid ? start + (angle / 720) * Math.PI * 2 : start;
    ctx.strokeStyle = valid ? '#e6eef8' : '#647a96';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
    ctx.stroke();
    ctx.fillStyle = valid ? '#e6eef8' : '#647a96';
    ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
    ctx.font = '700 15px ui-monospace, Consolas, monospace';
    ctx.fillText(valid ? angle.toFixed(1) + '°' : 'SEM SINAL', cx, cy + 4);
    ctx.textAlign = 'left';
  }

  function tone(node, level) {
    node.parentElement.classList.remove('is-ok', 'is-warn', 'is-err');
    if (level) node.parentElement.classList.add('is-' + level);
  }
  function setPerm(id, on) {
    const node = el(id);
    node.classList.toggle('on', !!on);
    node.classList.toggle('off', !on);
    node.querySelector('b').textContent = on ? 'LIBERADA' : 'BLOQUEADA';
  }

  function render(s) {
    lastState = s;
    el('rpm').textContent = s.rpm;
    el('rpm_target').textContent = s.rpm_target;
    el('rpm_target_label').textContent = s.rpm_target;
    el('rpm_slider').value = String(s.rpm_target);
    el('map_label').textContent = s.map_kpa + ' kPa';
    el('map_slider').value = String(s.map_kpa);
    el('iat_label').textContent = s.iat_c + ' °C';
    el('iat_slider').value = String(s.iat_c);
    el('run_state').textContent = paused ? 'PAUSADO' : (s.engine_running ? 'EM ROTAÇÃO' : 'PARADO');
    el('sim_clock').textContent = 't = ' + (s.sim_time_us / 1000000).toFixed(3) + ' s';

    el('ckp_state').textContent = s.ckp_state;
    el('ckp_errors').textContent = s.ckp_error_count;
    el('ckp_timeouts').textContent = s.ckp_timeout_count;
    tone(el('ckp_state'), s.ckp_state === 'SYNC_LOCKED' ? 'ok' : (s.ckp_state === 'SYNC_SEARCHING' ? 'warn' : 'err'));

    el('cmp_state').textContent = s.cmp_state;
    el('cmp_errors').textContent = s.cmp_error_count;
    tone(el('cmp_state'), s.cmp_state === 'CMP_SYNCED' ? 'ok' : (s.cmp_state === 'CMP_WAITING' ? 'warn' : 'err'));

    el('sync_str').textContent = s.sync_str;
    el('fault').textContent = s.fault;
    tone(el('sync_str'), s.sync_ok ? 'ok' : 'err');

    el('crank_angle').textContent = s.crank_angle_valid ? s.crank_angle.toFixed(1) + '° / 720°' : 'INVÁLIDO';
    el('advance').textContent = s.ignition_advance_deg > 0 ? s.ignition_advance_deg + '° BTDC' : '—';
    el('dwell').textContent = s.ignition_dwell_us > 0 ? s.ignition_dwell_us + ' µs' : '—';
    el('fired').textContent = s.ignition_total_fired + ' / ' + s.ignition_missed_events;
    el('fuel').textContent = s.fuel_ok ? s.fuel_pw_ms.toFixed(2) + ' ms (' + s.fuel_duty_pct.toFixed(1) + '%)' : 'BLOQUEADO';
    el('hold').textContent = s.guard_hold_active ? 'ATIVO' : 'INATIVO';
    el('guard_timeout').textContent = (s.guard_timeout_us / 1000).toFixed(0) + ' ms';
    el('edges').textContent = s.ckp_edges_generated + ' / ' + s.cmp_edges_generated;
    el('dwell_state').textContent = DWELL_LABELS[s.ignition_dwell_state] || String(s.ignition_dwell_state);

    const coilState = s.coil_state || (s.spark_level ? 'FAISCA' :
      (s.coil_active ? 'CARREGANDO' : (s.coil_armed ? 'ARMADO' : 'DESCARREGADO')));
    el('coil_state').textContent = COIL_LABELS[coilState] || coilState;
    el('coil_cyl').textContent = s.coil_cylinder >= 0 && s.coil_cylinder <= 3
      ? 'Bobina: C' + (s.coil_cylinder + 1) +
        (s.coil_active ? ' · carregando' : (s.coil_armed ? ' · armada' : ''))
      : 'Bobina: —';
    el('spark_releases').textContent = s.spark_releases;
    el('last_dwell').textContent = s.last_spark_dwell_us > 0 ? s.last_spark_dwell_us + ' µs' : '—';
    const coilCard = el('coil_card');
    coilCard.classList.toggle('is-charging', !!s.coil_active && !s.spark_level);
    coilCard.classList.toggle('is-spark', !!s.spark_level && !s.coil_active);
    coilCard.classList.toggle('is-armed', !!s.coil_armed && !s.coil_active && !s.spark_level);

    setPerm('perm_fuel', s.fuel_allowed);
    setPerm('perm_spark', s.spark_allowed);
    setPerm('perm_seq', s.sequential_allowed);

    document.querySelectorAll('.btn-fault').forEach((b) => {
      b.classList.toggle('active', !!s[b.dataset.flag]);
    });
    el('btn_pause').textContent = paused ? 'Retomar' : 'Pausar';

    drawScope(s.wave);
    drawAngle(s.crank_angle, s.crank_angle_valid);

    const items = s.events.slice(-12).reverse();
    el('event_log').innerHTML = items.map((e) =>
      `<li><span class="ts">${(e[0] / 1000).toFixed(1)} ms</span>` +
      `<span class="sev sev-${esc(e[1])}">${esc(e[1])}</span>` +
      `<span class="msg">${esc(e[2])}</span></li>`).join('');
  }

  function showScenarioResult(r) {
    lastScenario = r;
    const head = `<div class="res-head"><span class="res-pill ${r.passed ? 'ok' : 'err'}">` +
      `${r.passed ? 'APROVADO' : 'REPROVADO'}</span><strong>${esc(r.title)}</strong>` +
      `<span>${r.check_count - r.failure_count}/${r.check_count} critérios · ${(r.duration_us / 1000).toFixed(1)} ms simulados</span></div>`;
    const lines = r.checks.map((c) =>
      `<div class="check-line"><span class="mark ${c.passed ? 'ok' : 'err'}">${c.passed ? 'OK' : 'FALHA'}</span>` +
      `<span>${esc(c.label)}</span><span class="observed">${esc(c.observed)}</span></div>`).join('');
    el('scenario_result').innerHTML = head + lines;
  }

  function wireUI() {
    el('btn_start').addEventListener('click', () => { paused = false; command(CMD.START); render(getState()); });
    el('btn_stop').addEventListener('click', () => { paused = false; command(CMD.STOP); render(getState()); });
    el('btn_pause').addEventListener('click', () => { paused = !paused; render(getState()); });
    el('btn_reset').addEventListener('click', () => { paused = false; command(CMD.RESET); render(getState()); });
    el('btn_accel').addEventListener('click', () => { command(CMD.ACCEL, 500); render(getState()); });
    el('btn_decel').addEventListener('click', () => { command(CMD.DECEL, 500); render(getState()); });
    el('btn_clear').addEventListener('click', () => { command(CMD.CLEAR_FAULTS); render(getState()); });

    el('rpm_slider').addEventListener('input', (e) => { command(CMD.SET_RPM, Number(e.target.value)); render(getState()); });
    el('map_slider').addEventListener('input', (e) => { command(CMD.SET_MAP, Number(e.target.value)); render(getState()); });
    el('iat_slider').addEventListener('input', (e) => { command(CMD.SET_IAT, Number(e.target.value)); render(getState()); });

    document.querySelectorAll('.btn-fault').forEach((b) => {
      b.addEventListener('click', () => { command(Number(b.dataset.cmd)); render(getState()); });
    });

    const list = getScenarios();
    el('scenario_list').innerHTML = list.map((sc) =>
      `<button class="btn scenario-btn" data-id="${sc.id}" type="button">` +
      `<b>${sc.id}. ${esc(sc.title)}</b><small>${esc(sc.description)}</small></button>`).join('');
    el('scenario_list').addEventListener('click', (e) => {
      const btn = e.target.closest('.scenario-btn');
      if (!btn) return;
      document.querySelectorAll('.scenario-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      showScenarioResult(runScenario(Number(btn.dataset.id)));
    });
    el('btn_all_scenarios').addEventListener('click', () => {
      const results = [];
      for (const sc of list) results.push(runScenario(sc.id));
      const ok = results.filter((r) => r.passed).length;
      document.querySelectorAll('.scenario-btn').forEach((b) => {
        const r = results[Number(b.dataset.id) - 1];
        b.classList.toggle('pass', r.passed);
        b.classList.toggle('fail', !r.passed);
      });
      el('scenario_result').innerHTML =
        `<div class="res-head"><span class="res-pill ${ok === results.length ? 'ok' : 'err'}">` +
        `${ok}/${results.length} APROVADOS</span><strong>Todos os cenários C/WASM</strong></div>` +
        results.map((r) => `<div class="check-line"><span class="mark ${r.passed ? 'ok' : 'err'}">` +
          `${r.passed ? 'OK' : 'FALHA'}</span><span>${r.id}. ${esc(r.title)}</span>` +
          `<span class="observed">${r.check_count - r.failure_count}/${r.check_count}</span></div>`).join('');
    });
  }

  function frame(now) {
    if (api) {
      if (!paused && lastFrame) {
        const dtMs = Math.min(50, Math.max(0, now - lastFrame));
        if (dtMs > 0) advance(Math.round(dtMs * 1000));
      }
      lastFrame = now;
      render(getState());
    }
    requestAnimationFrame(frame);
  }

  async function boot() {
    if (!window.ECU_WASM_BASE64) { fatal('ecu_wasm_data.js ausente ou invalido.'); return; }
    try {
      const bytes = base64ToBytes(window.ECU_WASM_BASE64);
      const imports = {
        wasi_snapshot_preview1: {
          proc_exit: () => {},
          random_get: (ptr, len) => {
            const mem = new Uint8Array(api.memory.buffer);
            for (let i = 0; i < len; i++) mem[ptr + i] = (i * 37 + 11) & 255;
            return 0;
          }
        }
      };
      const mod = await WebAssembly.instantiate(bytes, imports);
      api = mod.instance.exports;
      api.ecu_init();
      wireUI();
      render(getState());
      setStatus('WASM: ATIVO (C11)', 'badge-ok');
      requestAnimationFrame(frame);
    } catch (err) {
      fatal(String(err && err.message ? err.message : err));
    }
  }

  window.ECU = {
    isReady: () => !!api,
    getState: () => lastState,
    command: (cmd, value) => { command(cmd, value); render(getState()); return getState(); },
    advance: (us) => { advance(us); render(getState()); return getState(); },
    runScenario: (id) => { const r = runScenario(id); showScenarioResult(r); return r; },
    setPaused: (v) => { paused = !!v; render(getState()); },
    isPaused: () => paused,
    CMD
  };
  boot();
})();
