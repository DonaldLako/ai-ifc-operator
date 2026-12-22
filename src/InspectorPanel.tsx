/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import type { IfcQuery } from '@ifc-lite/query';

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  return String(value);
}

export default function InspectorPanel({
  ifcQuery,
  expressId,
  extraSelectedCount = 0,
  onClose,
}: {
  ifcQuery: IfcQuery | null;
  expressId: number | null;
  extraSelectedCount?: number;
  /** Omit when the Inspector is docked (always visible, nothing to close). */
  onClose?: () => void;
}) {
  const entity = useMemo(() => {
    if (!ifcQuery || expressId === null) return null;
    try {
      return ifcQuery.entity(expressId);
    } catch {
      return null;
    }
  }, [ifcQuery, expressId]);

  const attributes = useMemo(() => entity?.allAttributes() ?? [], [entity]);
  const propertySets = useMemo(() => entity?.properties() ?? [], [entity]);
  const quantitySets = useMemo(() => entity?.quantities() ?? [], [entity]);

  return (
    <aside className="chatPanel">
      <div className="chatHeader">
        <div>
          <p className="label">Inspector</p>
          <p className="chatSubtitle">
            {entity ? entity.type : expressId === null ? 'No selection' : 'Loading...'}
            {extraSelectedCount > 0 ? ' (+' + extraSelectedCount + ' more selected)' : ''}
          </p>
        </div>
        {onClose && (
          <div className="chatHeaderActions">
            <button type="button" className="iconButton" onClick={onClose} aria-label="Close inspector">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )}
      </div>

      <div className="chatMessages">
        {!entity && (
          <p className="chatEmpty">
            Click an element in the 3D view or the Hierarchy tree to see its properties here.
          </p>
        )}

        {entity && (
          <>
            <div className="inspectorSection">
              <p className="inspectorSectionTitle">Identity</p>
              <div className="inspectorRow">
                <span className="inspectorKey">Name</span>
                <span className="inspectorValue">{entity.name || '—'}</span>
              </div>
              <div className="inspectorRow">
                <span className="inspectorKey">Type</span>
                <span className="inspectorValue">{entity.type}</span>
              </div>
              <div className="inspectorRow">
                <span className="inspectorKey">GlobalId</span>
                <span className="inspectorValue inspectorMono" title={entity.globalId}>
                  {entity.globalId}
                </span>
              </div>
              <div className="inspectorRow">
                <span className="inspectorKey">Express ID</span>
                <span className="inspectorValue inspectorMono">{entity.expressId}</span>
              </div>
            </div>

            {attributes.length > 0 && (
              <div className="inspectorSection">
                <p className="inspectorSectionTitle">Attributes</p>
                {attributes.map((attr) => (
                  <div className="inspectorRow" key={attr.name}>
                    <span className="inspectorKey">{attr.name}</span>
                    <span className="inspectorValue">{formatValue(attr.value)}</span>
                  </div>
                ))}
              </div>
            )}

            {propertySets.map((pset) => (
              <div className="inspectorSection" key={pset.name + pset.globalId}>
                <p className="inspectorSectionTitle">{pset.name}</p>
                {pset.properties.map((prop) => (
                  <div className="inspectorRow" key={prop.name}>
                    <span className="inspectorKey">{prop.name}</span>
                    <span className="inspectorValue">
                      {formatValue(prop.value)}
                      {prop.unit ? ' ' + prop.unit : ''}
                    </span>
                  </div>
                ))}
              </div>
            ))}

            {quantitySets.map((qset) => (
              <div className="inspectorSection" key={qset.name}>
                <p className="inspectorSectionTitle">{qset.name}</p>
                {qset.quantities.map((q) => (
                  <div className="inspectorRow" key={q.name}>
                    <span className="inspectorKey">{q.name}</span>
                    <span className="inspectorValue">
                      {formatValue(q.value)}
                      {q.unit ? ' ' + q.unit : ''}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
