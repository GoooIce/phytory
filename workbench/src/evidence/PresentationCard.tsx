import { useEffect } from 'react';
import { useWorkbench } from '../store.ts';
import { EvidenceSpecimen } from './EvidenceSpecimen.tsx';
import { Icon } from '../canvas/icons.tsx';

/** Optional single-record presentation. It is read-only: no editing chrome, no
 *  model call, no evidence mutation. Esc or the close button returns focus. */
export function PresentationCard({ nodeId }: { nodeId: string }) {
  const node = useWorkbench((state) => state.nodes.find((candidate) => candidate.id === nodeId));
  const stop = useWorkbench((state) => state.stopPresentation);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stop]);

  if (node?.data.record === undefined || node?.data.record === null) return null;
  return (
    <div className="wb-presentation-card" role="dialog" aria-modal="true" aria-label="只读证据演示" data-presentation-card="">
      <header className="wb-presentation-card-head">
        <div>
          <span className="wb-pill wb-pill--material" data-presentation-badge="">只读演示</span>
          <span className="wb-index-project">dataset {node.data.record.datasetVersion ?? 'not_recorded'}</span>
          {node.data.record.fixture ? <span className="wb-pill wb-pill--fixture">离线样例</span> : null}
        </div>
        <button type="button" className="wb-toolbar-btn" onClick={stop} data-presentation-close="">
          <Icon name="close" />退出演示
        </button>
      </header>
      <div className="wb-presentation-card-body">
        <EvidenceSpecimen record={node.data.record} variant="full" />
      </div>
      <footer className="wb-presentation-card-foot">
        {node.data.record.fixture ? '离线样例不可引用/分享。' : '只读演示：不写证据、不调用模型；Esc 退出。'}
      </footer>
    </div>
  );
}
