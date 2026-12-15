import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import { useDesktopReleaseController } from '../../lib/settings-slices/desktop-release-slice.ts';

export function DesktopReleaseSection({
  focused = false,
  locale = 'zh',
  env,
}: {
  focused?: boolean;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
}) {
  const { snapshot, controller } = useDesktopReleaseController(env);
  if (!snapshot.hasReleaseInfoBridge) return null;
  const isEn = locale === 'en';

  return (
    <section
      className="wb-settings-card"
      data-settings-section="desktop-release"
      data-settings-focused={focused ? 'true' : undefined}
      tabIndex={focused ? -1 : undefined}
    >
      <h2>{isEn ? 'Desktop Version & Downloads' : '桌面端版本与下载'}</h2>
      <dl className="wb-settings-kv">
        <dt>{isEn ? 'Current version' : '当前版本'}</dt>
        <dd>
          {snapshot.releaseInfo
            ? `v${snapshot.releaseInfo.currentVersion}`
            : (isEn ? 'Unavailable' : '暂不可用')}
        </dd>
      </dl>
      <p className="wb-settings-note">
        {isEn
          ? 'Download new releases manually from GitHub Releases and verify SHA256SUMS.txt before installing. Phytory Desktop never checks for or downloads updates in the background.'
          : '请前往 GitHub Releases 手动下载新版本，安装前核对同一版本的 SHA256SUMS.txt。桌面端不会在后台检查或下载更新。'}
      </p>
      <div className="wb-settings-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => { void controller.openReleasesPage(locale); }}
        >
          {isEn ? 'Open GitHub Releases' : '前往 GitHub Releases'}
        </button>
      </div>
      {snapshot.releaseError ? (
        <div className="wb-index-warning" role="status" data-desktop-release-error="">
          {snapshot.releaseError}
        </div>
      ) : null}
    </section>
  );
}
