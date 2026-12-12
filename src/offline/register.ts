import { element } from '../ui/dom';
import { appController, appScope, offlineSupported, reportOfflineRegistration, workerUrl } from './platform';

export async function registerOffline(beforeReload: () => Promise<string | undefined>) {
  if (!offlineSupported()) return;
  let running = appController();
  let approved: ServiceWorker | null = null;
  let checking = false;
  let lastCheck = Date.now();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const workers = navigator.serviceWorker;
  const toast = element('aside', 'pwa-update');
  toast.hidden = true;
  const status = element('p', '', '有新版本');
  status.setAttribute('role', 'status');
  const apply = element('button', '', '点击更新');
  apply.type = 'button';
  toast.append(status, apply);
  document.body.append(toast);

  try {
    const registration = await workers.register(workerUrl(), { scope: appScope().href, updateViaCache: 'none' });
    const mentionUpdate = () => {
      reportOfflineRegistration();
      const changed = appController() && appController() !== running;
      toast.hidden = !running || !(registration.waiting || changed);
    };
    const watch = (installing: ServiceWorker | null) => {
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed') mentionUpdate();
        if (installing.state === 'redundant' && !appController()) reportOfflineRegistration(true);
      });
    };
    registration.addEventListener('updatefound', () => watch(registration.installing));
    watch(registration.installing);
    running ??= appController();
    workers.addEventListener('controllerchange', async () => {
      const current = appController();
      if (!current) return;
      running ??= current;
      mentionUpdate();
      if (current !== approved) return;
      approved = null;
      clearTimeout(timeout);
      const problem = await beforeReload();
      if (problem) {
        status.textContent = problem;
        apply.disabled = false;
        return;
      }
      window.location.reload();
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
      const waiting = registration.waiting;
      if (waiting) {
        approved = waiting;
        status.textContent = '正在应用新版本…';
        waiting.postMessage({ type: 'SKIP_WAITING' });
        timeout = setTimeout(() => {
          approved = null;
          status.textContent = '更新尚未就绪，请重试。';
          apply.disabled = false;
        }, 15_000);
      } else if (appController() && appController() !== running) {
        window.location.reload();
      } else {
        apply.disabled = false;
        mentionUpdate();
      }
    });

    function checkForUpdate() {
      if (checking || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      checking = true;
      void registration.update().catch(() => {}).finally(() => { checking = false; });
    }
    window.addEventListener('online', checkForUpdate);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
    mentionUpdate();
  } catch {
    toast.remove();
    reportOfflineRegistration(true);
  }
}
