import { element } from '../ui/dom';
import type { Failure } from './fetch';
import { appController, appScope, matchesPage, offlineEvents, offlineStatus, offlineSupported, readWorkerStatus,
  reportOfflineStatus, workerUrl, type OfflineStatus, type WorkerStatus } from './platform';

export function registerOffline(beforeReload: () => Promise<string | undefined>) {
  if (!offlineSupported()) return;
  const workers = navigator.serviceWorker;
  const scope = appScope().href;
  let registration: ServiceWorkerRegistration | undefined;
  let registering: Promise<void> | undefined;
  let checking = false;
  let failed = false;
  let lastUpdate = Date.now();
  let started = performance.now();
  let lastVisible = started;
  let foreground = document.hidden ? undefined : started;
  let paused = 0;
  let approved: ServiceWorker | null = null;
  let running = appController();
  let reportedWorker: ServiceWorker | null = null;
  let details: WorkerStatus | undefined;
  let progress: OfflineStatus['progress'];
  let installingBuild: string | undefined;
  let refreshVersion = 0;
  let failure: Failure | undefined;
  const watched = new WeakSet<ServiceWorker>();
  const extrasRequested = new WeakSet<ServiceWorker>();
  let retireAfter = 0;
  const stages: OfflineStatus['stages'] = {};

  const toast = element('aside', 'pwa-update');
  toast.hidden = true;
  const status = element('p', '', '有新版本');
  status.setAttribute('role', 'status');
  const apply = element('button', '', '点击更新');
  apply.type = 'button';
  toast.append(status, apply);
  document.body.append(toast);

  function publish() {
    const controller = appController();
    if (!running && controller) running = controller;
    const active = registration?.active;
    const waiting = registration?.waiting;
    const install = registration?.installing;
    const samePage = details && matchesPage(details.manifest);
    const phase = controller ? (details && !samePage ? 'previous' : 'ready')
      : active ? (active.state === 'activating' ? 'activating' : 'unclaimed')
      : waiting ? 'waiting' : install ? (install.state === 'activating' ? 'activating' : 'installing')
      : failed ? 'failed' : 'registering';
    const elapsed = Math.round((paused + (foreground === undefined ? 0 : performance.now() - foreground)) / 1000);
    if (phase !== offlineStatus().phase || stages[phase] === undefined) stages[phase] = elapsed;
    reportOfflineStatus({ phase, elapsed, stages: { ...stages }, worker: samePage ? details : undefined,
      build: details?.manifest.build ?? installingBuild, progress, failure, reopen: phase === 'unclaimed' || phase === 'previous',
      registration: registration ? { installing: install?.state, waiting: waiting?.state, active: active?.state,
        controlled: Boolean(controller) } : undefined });
    toast.hidden = !(running && (waiting || (controller && controller !== running)));
  }

  function watch(worker: ServiceWorker | null | undefined) {
    if (!worker || watched.has(worker)) return;
    watched.add(worker);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'redundant' && !registration?.active && !registration?.installing) failed = true;
      void refresh();
    });
  }

  function bind(value?: ServiceWorkerRegistration) {
    if (!value || value.scope !== scope || value === registration) return;
    if (![value.active, value.installing, value.waiting].some(worker => worker?.scriptURL === workerUrl())) return;
    registration = value;
    value.addEventListener('updatefound', () => {
      progress = undefined;
      installingBuild = undefined;
      failure = undefined;
      watch(value.installing);
      void refresh();
    });
  }

  async function refresh() {
    const checkpoint = ++refreshVersion;
    watch(registration?.installing);
    watch(registration?.waiting);
    watch(registration?.active);
    const controller = appController();
    const worker = controller ?? registration?.installing ?? registration?.waiting ?? registration?.active;
    if (reportedWorker !== worker) details = undefined;
    publish();
    if (!worker) return;
    const response = await readWorkerStatus(worker);
    if (checkpoint !== refreshVersion) return;
    if (response) {
      reportedWorker = worker;
      details = response;
      const matched = matchesPage(response.manifest) && !response.unavailable;
      if (response.installFailure || (controller && !response.missing && matched)) failure = response.installFailure;
      if (controller && matched && !extrasRequested.has(controller)) {
        extrasRequested.add(controller);
        controller.postMessage({ type: 'OFFLINE_INSTALL_EXTRAS' });
      }
      if (controller && matched && !response.missing && Date.now() >= retireAfter) {
        retireAfter = Date.now() + 60_000;
        controller.postMessage({ type: 'OFFLINE_RETIRE', build: response.manifest.build });
      }
    }
    publish();
  }

  function inspect() {
    void workers.getRegistration(scope).then(value => { bind(value); void refresh(); }, () => publish());
  }

  function enroll() {
    if (registering) return registering;
    failed = false;
    registering = workers.register(workerUrl(), { scope, updateViaCache: 'none' }).then(value => {
      if (value.scope !== scope) throw Error('离线服务作用范围不匹配');
      bind(value);
    }).catch(() => { failed = true; failure ??= navigator.onLine ? 'network' : 'offline'; }).finally(() => {
      registering = undefined;
      void refresh();
    });
    publish();
    return registering;
  }

  async function safeReload() {
    const problem = await beforeReload();
    if (!problem) window.location.reload();
    else {
      status.textContent = problem;
      toast.hidden = false;
      apply.disabled = false;
    }
  }

  workers.addEventListener('controllerchange', () => {
    failed = false;
    failure = undefined;
    progress = undefined;
    void refresh();
    if (approved && appController() === approved) {
      approved = null;
      void safeReload();
    }
  });
  workers.addEventListener('message', event => {
    const source = event.source;
    if (!(source instanceof ServiceWorker) || source.scriptURL !== workerUrl() || event.data?.type !== 'OFFLINE_PROGRESS') return;
    if (event.data.phase !== 'core' && source === appController()) { void refresh(); return; }
    if (event.data.phase !== 'core' || (appController() && source !== registration?.installing)) return;
    installingBuild = event.data.build;
    progress = { completed: event.data.completed, total: event.data.total, recent: event.data.recent, failure: event.data.failure };
    failure = event.data.failure;
    if (failure && !appController()) failed = true;
    publish();
  });

  apply.addEventListener('click', async () => {
    if (apply.disabled) return;
    apply.disabled = true;
    const problem = await beforeReload();
    if (problem) {
      status.textContent = problem;
      apply.disabled = false;
      return;
    }
    const waiting = registration?.waiting;
    if (!waiting) { await safeReload(); return; }
    approved = waiting;
    status.textContent = '正在应用新版本…';
    waiting.postMessage({ type: 'SKIP_WAITING' });
    window.setTimeout(() => {
      if (approved !== waiting) return;
      approved = null;
      status.textContent = '更新尚未就绪，请重试。';
      apply.disabled = false;
    }, 15_000);
  });

  function checkUpdate(force = false) {
    if (!registration || checking || registration.installing || registration.waiting ||
        (!force && Date.now() - lastUpdate < 60_000)) return;
    lastUpdate = Date.now();
    checking = true;
    void registration.update().catch(() => {}).finally(() => { checking = false; inspect(); });
  }

  function retry() {
    const controller = appController();
    if (controller && details && matchesPage(details.manifest)) {
      controller.postMessage({ type: 'OFFLINE_REPAIR_CORE' });
      controller.postMessage({ type: 'OFFLINE_INSTALL_EXTRAS' });
    } else if (!registration?.active && !registration?.installing && !registration?.waiting && !registering) {
      started = performance.now();
      foreground = document.hidden ? undefined : started;
      paused = 0;
      Object.keys(stages).forEach(key => delete stages[key as OfflineStatus['phase']]);
      progress = undefined;
      installingBuild = undefined;
      failure = undefined;
      void enroll();
    }
    checkUpdate(true);
    inspect();
  }

  offlineEvents.addEventListener('check', inspect);
  offlineEvents.addEventListener('retry', retry);
  offlineEvents.addEventListener('reopen', () => void safeReload());
  window.addEventListener('online', () => {
    if (failed || details?.missing || details?.extrasFailure) retry();
    else { inspect(); checkUpdate(); }
  });
  window.addEventListener('offline', publish);
  window.addEventListener('pageshow', inspect);
  document.addEventListener('visibilitychange', () => {
    const now = performance.now();
    if (document.hidden) {
      if (foreground !== undefined) paused += now - foreground;
      foreground = undefined;
    } else {
      foreground = now;
      lastVisible = now;
      inspect();
      checkUpdate();
    }
  });
  let lastBoundary = 0;
  window.setInterval(() => {
    if (document.hidden || (offlineStatus().phase === 'ready' && details)) return;
    publish();
    const elapsed = offlineStatus().elapsed;
    const boundary = elapsed >= 30 ? 30 : elapsed >= 15 ? 15 : 0;
    if (boundary !== lastBoundary || (!details && appController() && performance.now() - lastVisible >= 3000)) {
      lastBoundary = boundary;
      lastVisible = performance.now();
      inspect();
    }
  }, 1000);
  inspect();
  void enroll();
}
