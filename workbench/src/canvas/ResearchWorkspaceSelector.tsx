import { useEffect, useState } from 'react';
import { defaultMaterialsHost, hasMaterialsHostBridge } from '../lib/host-bridge.ts';

/** Selection is explicit: a canvas itself does not identify a dsh workspace. */
export function ResearchWorkspaceSelector({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [items, setItems] = useState<Array<{ workspaceId: string; title?: string }>>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      if (!hasMaterialsHostBridge()) return;
      setItems(defaultMaterialsHost.listWorkspaces());
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }, []);
  return <label className="wb-research-field"><span>执行工作区</span>
    <select aria-label="执行工作区" value={value} onChange={event => onChange(event.currentTarget.value)}>
      <option value="">未指定工作区</option>
      {value && !items.some(item => item.workspaceId === value) ? <option value={value}>工作区不可用：{value}</option> : null}
      {items.map(item => <option key={item.workspaceId} value={item.workspaceId}>{item.title || item.workspaceId}</option>)}
    </select>
    {error ? <span role="alert">{error}</span> : null}
  </label>;
}
