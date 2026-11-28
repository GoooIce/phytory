import { useState } from 'react';
import { retrieveOriginalFile } from '../../lib/local-material-storage.ts';

export function RetrieveOriginalButton({
  handleId,
  filename,
}: {
  handleId?: string;
  filename: string;
}) {
  const [failed, setFailed] = useState(false);

  if (!handleId) {
    return <span className="wb-pdf-mode-tag">原文件副本不可用</span>;
  }

  return (
    <div className="wb-retrieve-wrap nodrag nopan">
      <button
        type="button"
        className="wb-toolbar-btn retrieveFile"
        data-retrieve-file=""
        onClick={event => {
          event.stopPropagation();
          setFailed(false);
          void retrieveOriginalFile(handleId, filename).catch(() => setFailed(true));
        }}
      >
        取回原文件
      </button>
      {failed ? <p role="alert" className="wb-retrieve-error">未能取回原文件。</p> : null}
    </div>
  );
}
