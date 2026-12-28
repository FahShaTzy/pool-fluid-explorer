import './style.css';
import {
  PoolExplorerApp,
  type CameraMode,
  type FluidSettings,
  type QualityPreset,
} from './poolSimulation.js';

const appEl = document.querySelector<HTMLDivElement>('#app')!;
appEl.innerHTML = `
  <div class="viewport">
    <div id="canvas-host" class="canvas-host"></div>

    <div class="hud-top-left glass">
      <div class="brand-row">
        <span class="dot"></span>
        <h1>Pool Explorer</h1>
        <span id="player-badge" class="badge">On Deck</span>
      </div>
      <div class="metrics">
        <span><strong id="fps">—</strong> FPS</span>
        <span class="sep">·</span>
        <span><strong id="particle-count">—</strong> particles</span>
      </div>
    </div>

    <div class="hud-top-right">
      <div class="toolbar glass">
        <button id="btn-perf" class="pill-btn perf-btn" aria-pressed="false" title="Toggle Optimal 60 FPS Mode (lighter render & solver)">
          <span class="perf-dot" aria-hidden="true"></span>
          <span>60 FPS</span>
        </button>
        <button id="btn-play" class="icon-btn" title="Pause / Resume (P)" aria-label="Pause simulation">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
        </button>
        <button id="btn-reset" class="icon-btn" title="Reset pool & player (R)" aria-label="Reset simulation">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
        </button>
        <button id="btn-camera" class="pill-btn" title="Toggle Follow / Free Orbit camera (V)">
          <span id="camera-label">Follow</span>
        </button>
        <button id="btn-settings" class="icon-btn" title="Water settings" aria-label="Toggle water settings" aria-expanded="false">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2.2" fill="currentColor"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="15" cy="17" r="2.2" fill="currentColor"/></svg>
        </button>
      </div>

      <div id="settings-popover" class="popover glass" hidden>
        <label class="toggle-row perf-row" for="perf-mode">
          <span>Optimal 60 FPS Mode</span>
          <input id="perf-mode" type="checkbox" />
        </label>

        <div class="field">
          <label for="quality">Particles</label>
          <select id="quality">
            <option value="low">Low · 5,000</option>
            <option value="medium" selected>Medium · 10,000</option>
            <option value="high">High · 20,000</option>
          </select>
        </div>

        <div class="field">
          <div class="field-row">
            <label for="viscosity">Viscosity</label>
            <span id="viscosity-val" class="val">0.012</span>
          </div>
          <input id="viscosity" type="range" min="0" max="0.15" step="0.002" value="0.012" />
        </div>

        <div class="field">
          <div class="field-row">
            <label for="tension">Surface Tension</label>
            <span id="tension-val" class="val">0.08</span>
          </div>
          <input id="tension" type="range" min="0" max="0.25" step="0.01" value="0.08" />
        </div>

        <label class="toggle-row" for="show-particles">
          <span>Show Particles</span>
          <input id="show-particles" type="checkbox" />
        </label>

        <div class="credit-note">
          Fluid engine by
          <a href="https://github.com/dgreenheck/threejs-particle-fluids" target="_blank" rel="noopener">Daniel Greenheck</a>
          (MIT)
        </div>
      </div>
    </div>

    <div class="hud-bottom glass">
      <span><kbd>WASD</kbd> Move</span>
      <span><kbd>Space</kbd> Jump / Swim</span>
      <span><kbd>Shift</kbd> Sprint</span>
      <span><kbd>C</kbd> Dive</span>
      <span><kbd>F</kbd> Cannonball</span>
      <span>Drag Look · Click Water</span>
    </div>

    <div id="loading" class="overlay">
      <div class="loading-card glass">
        <span class="spinner"></span>
        <div>
          <strong>Preparing WebGPU Fluid Pool</strong>
          <p id="loading-copy">Initializing particles and shaders…</p>
        </div>
      </div>
    </div>

    <div id="error" class="overlay" hidden>
      <div class="error-card glass">
        <h2>WebGPU Unavailable</h2>
        <p id="error-copy"></p>
        <p class="sub">Open this page on localhost or HTTPS in a WebGPU-enabled browser (Chrome / Edge).</p>
      </div>
    </div>
  </div>
`;

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const host = el<HTMLDivElement>('canvas-host');
const fpsEl = el<HTMLElement>('fps');
const particlesEl = el<HTMLElement>('particle-count');
const badgeEl = el<HTMLElement>('player-badge');
const perfBtn = el<HTMLButtonElement>('btn-perf');
const perfCheckbox = el<HTMLInputElement>('perf-mode');
const playBtn = el<HTMLButtonElement>('btn-play');
const resetBtn = el<HTMLButtonElement>('btn-reset');
const cameraBtn = el<HTMLButtonElement>('btn-camera');
const cameraLabel = el<HTMLElement>('camera-label');
const settingsBtn = el<HTMLButtonElement>('btn-settings');
const settingsPopover = el<HTMLDivElement>('settings-popover');
const qualitySelect = el<HTMLSelectElement>('quality');
const viscosityInput = el<HTMLInputElement>('viscosity');
const viscosityVal = el<HTMLElement>('viscosity-val');
const tensionInput = el<HTMLInputElement>('tension');
const tensionVal = el<HTMLElement>('tension-val');
const showParticlesInput = el<HTMLInputElement>('show-particles');
const loadingEl = el<HTMLDivElement>('loading');
const loadingCopy = el<HTMLElement>('loading-copy');
const errorEl = el<HTMLDivElement>('error');
const errorCopy = el<HTMLElement>('error-copy');

const PLAY_SVG = `<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M7 5.5v13l11-6.5z"/></svg>`;
const PAUSE_SVG = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>`;

const urlPerf = new URL(location.href).searchParams.get('perf') === '1';
let performanceMode = urlPerf;
let savedQuality: QualityPreset | undefined;

const initialSettings: FluidSettings = {
  quality: urlPerf ? 'low' : 'medium',
  viscosity: 0.012,
  surfaceTension: 0.08,
  showParticles: false,
  performanceMode: urlPerf,
};

function showError(err: unknown): void {
  loadingEl.hidden = true;
  errorEl.hidden = false;
  errorCopy.textContent = err instanceof Error ? err.message : String(err);
}

const sim = new PoolExplorerApp(
  initialSettings,
  (stats) => {
    fpsEl.textContent = Math.round(stats.fps).toString();
    particlesEl.textContent = stats.particles.toLocaleString('en-US');
    if (stats.player.swimming) {
      badgeEl.textContent = 'Swimming';
      badgeEl.dataset.state = 'water';
    } else if (stats.player.inWater) {
      badgeEl.textContent = 'Wading';
      badgeEl.dataset.state = 'water';
    } else if (stats.player.onDivingBoard) {
      badgeEl.textContent = 'Diving Board';
      badgeEl.dataset.state = 'board';
    } else {
      badgeEl.textContent = 'On Deck';
      badgeEl.dataset.state = 'deck';
    }
  },
  showError,
);

function syncPlayButton(): void {
  playBtn.innerHTML = sim.playing ? PAUSE_SVG : PLAY_SVG;
  playBtn.setAttribute('aria-label', sim.playing ? 'Pause simulation' : 'Resume simulation');
}

function toggleCameraMode(): void {
  const next: CameraMode = sim.cameraMode === 'follow' ? 'orbit' : 'follow';
  sim.setCameraMode(next);
  cameraLabel.textContent = next === 'follow' ? 'Follow' : 'Orbit';
}

let busy = false;
async function runBusy(label: string, fn: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  loadingCopy.textContent = label;
  loadingEl.hidden = false;
  await new Promise(requestAnimationFrame);
  try {
    await fn();
  } catch (err) {
    showError(err);
  } finally {
    loadingEl.hidden = true;
    busy = false;
  }
}

function syncPerfUi(): void {
  perfBtn.setAttribute('aria-pressed', String(performanceMode));
  perfBtn.classList.toggle('active', performanceMode);
  perfCheckbox.checked = performanceMode;
}

function togglePerformanceMode(enabled: boolean): void {
  if (enabled === performanceMode || busy) return;
  performanceMode = enabled;
  let targetQuality: QualityPreset;
  if (enabled) {
    savedQuality ??= qualitySelect.value as QualityPreset;
    targetQuality = 'low';
  } else {
    targetQuality = savedQuality ?? 'medium';
    savedQuality = undefined;
  }
  qualitySelect.value = targetQuality;
  syncPerfUi();
  const url = new URL(location.href);
  if (enabled) url.searchParams.set('perf', '1');
  else url.searchParams.delete('perf');
  history.replaceState(null, '', url);
  void runBusy(
    enabled ? 'Switching to Optimal 60 FPS Mode…' : 'Restoring full water quality…',
    () => sim.setPerformanceMode(enabled, targetQuality),
  );
}

perfBtn.addEventListener('click', () => togglePerformanceMode(!performanceMode));
perfCheckbox.addEventListener('change', () => togglePerformanceMode(perfCheckbox.checked));

playBtn.addEventListener('click', () => {
  sim.playing = !sim.playing;
  syncPlayButton();
});

resetBtn.addEventListener('click', () => {
  void runBusy('Resetting pool and player…', () => sim.resetAll());
});

cameraBtn.addEventListener('click', toggleCameraMode);

settingsBtn.addEventListener('click', () => {
  const open = settingsPopover.hidden;
  settingsPopover.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
});

qualitySelect.addEventListener('change', () => {
  const quality = qualitySelect.value as QualityPreset;
  void runBusy('Rebuilding water particles…', () => sim.setQuality(quality));
});

viscosityInput.addEventListener('input', () => {
  const v = Number(viscosityInput.value);
  viscosityVal.textContent = v.toFixed(3);
  sim.setViscosity(v);
});

tensionInput.addEventListener('input', () => {
  const v = Number(tensionInput.value);
  tensionVal.textContent = v.toFixed(2);
  sim.setSurfaceTension(v);
});

showParticlesInput.addEventListener('change', () => {
  sim.setShowParticles(showParticlesInput.checked);
});

// Close popover when clicking outside
window.addEventListener('pointerdown', (e) => {
  if (
    !settingsPopover.hidden &&
    !settingsPopover.contains(e.target as Node) &&
    !settingsBtn.contains(e.target as Node)
  ) {
    settingsPopover.hidden = true;
    settingsBtn.setAttribute('aria-expanded', 'false');
  }
});

// Keyboard shortcuts (non-conflicting with WASD + Space + Shift + C + F)
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'KeyP') {
    sim.playing = !sim.playing;
    syncPlayButton();
  } else if (e.code === 'KeyR') {
    void runBusy('Resetting pool and player…', () => sim.resetAll());
  } else if (e.code === 'KeyV') {
    toggleCameraMode();
  }
});

// Boot the simulation
qualitySelect.value = initialSettings.quality;
syncPerfUi();
void (async () => {
  await new Promise(requestAnimationFrame);
  try {
    await sim.init(host);
    loadingEl.hidden = true;
    sim.start();
  } catch (err) {
    showError(err);
  }
})();
