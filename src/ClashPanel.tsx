/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import type { Clash, ClashGroup, ClashResult, ClashReviewStatus } from '@ifc-lite/clash';
import { clashReviewKey } from '@ifc-lite/clash';

const AUTHOR_STORAGE_KEY = 'ifc-lite-viewer:clash-author';

function loadStoredAuthor(): string {
  try {
    return localStorage.getItem(AUTHOR_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function severityClass(severity: string): string {
  if (severity === 'critical') return 'statusBadge statusBadgeOpen';
  if (severity === 'major') return 'statusBadge statusBadgeProgress';
  return 'statusBadge statusBadgeNeutral';
}

function reviewClass(status: ClashReviewStatus | undefined): string {
  if (status === 'resolved' || status === 'accepted') return 'statusBadge statusBadgeResolved';
  return 'statusBadge statusBadgeOpen';
}

function ClashMemberRow({
  clash,
  review,
  onSelect,
  onSetReview,
}: {
  clash: Clash;
  review: ClashReviewStatus | undefined;
  onSelect: (clash: Clash) => void;
  onSetReview: (clash: Clash, status: ClashReviewStatus) => void;
}) {
  return (
    <div className="clashMemberRow">
      <button type="button" className="treeRow clashMemberButton" onClick={() => onSelect(clash)} title="View in 3D">
        <span className={severityClass(clash.severity)}>{clash.severity}</span>
        <span className="clashMemberNames">
          {clash.a.name || clash.a.tag} <span className="chatSubtitle">vs</span> {clash.b.name || clash.b.tag}
        </span>
        <span className="clashDistance">{(clash.distance * 1000).toFixed(0)} mm</span>
      </button>
      <select
        className="chatModelSelect clashReviewSelect"
        value={review ?? 'open'}
        onChange={(e) => onSetReview(clash, e.target.value as ClashReviewStatus)}
      >
        <option value="open">Open</option>
        <option value="resolved">Resolved</option>
        <option value="accepted">Accepted</option>
      </select>
    </div>
  );
}

function ClashGroupRow({
  group,
  reviews,
  onSelect,
  onSetReview,
}: {
  group: ClashGroup;
  reviews: Map<string, ClashReviewStatus>;
  onSelect: (clash: Clash) => void;
  onSetReview: (clash: Clash, status: ClashReviewStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="clashGroup">
      <button type="button" className="clashGroupHeader" onClick={() => setOpen((v) => !v)}>
        <span className="treeToggle">{open ? '▾' : '▸'}</span>
        <span className={severityClass(group.severity)}>{group.severity}</span>
        <span className="clashGroupTitle">{group.title}</span>
        <span className="treeTypeCount">{group.members.length}</span>
      </button>
      {open && (
        <div className="clashMemberList">
          {group.members.map((clash) => (
            <ClashMemberRow
              key={clash.id}
              clash={clash}
              review={reviews.get(clashReviewKey(clash))}
              onSelect={onSelect}
              onSetReview={onSetReview}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function ClashPanel({
  running,
  progress,
  result,
  groups,
  reviews,
  error,
  onRun,
  onClose,
  onSelectClash,
  onSetReview,
  onExportBcf,
}: {
  running: boolean;
  progress: { done: number; total: number } | null;
  result: ClashResult | null;
  groups: ClashGroup[];
  reviews: Map<string, ClashReviewStatus>;
  error: string | null;
  onRun: () => void;
  onClose: () => void;
  onSelectClash: (clash: Clash) => void;
  onSetReview: (clash: Clash, status: ClashReviewStatus) => void;
  onExportBcf: (author: string) => void;
}) {
  const [author, setAuthor] = useState(loadStoredAuthor);

  const summary = useMemo(() => {
    if (!result) return null;
    const { critical = 0, major = 0, minor = 0, info = 0 } = result.summary.bySeverity;
    return { critical, major, minor, info, total: result.summary.total };
  }, [result]);

  return (
    <div className="modalCard clashCard modalCardFloating">
      <div className="chatHeader">
        <div>
          <p className="label">Clash detection</p>
          <p className="chatSubtitle">Discipline matrix · hard clashes</p>
        </div>
        <button type="button" className="iconButton" onClick={onClose} aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="modalBody">
        <p className="chatHint">
          Runs a Navisworks/BIM-Collab-ZOOM-style discipline matrix (Architecture vs Structure, MEP vs
            Structure, etc.) at hard-clash (interpenetration) mode across every currently loaded, indexed
            model — using the same real geometry already in the 3D view.
          </p>

          <button type="button" className="uploadButton uploadButtonPrimary" onClick={onRun} disabled={running}>
            {running ? 'Running clash detection...' : result ? 'Run again' : 'Run clash detection'}
          </button>

          {running && progress && (
            <p className="chatHint">
              {progress.done}/{progress.total} candidate pairs checked
            </p>
          )}
          {error && <div className="chatError">{error}</div>}

          {summary && (
            <>
              <div className="clashSummaryRow">
                <span className="statusBadge statusBadgeOpen">{summary.critical} critical</span>
                <span className="statusBadge statusBadgeProgress">{summary.major} major</span>
                <span className="statusBadge statusBadgeNeutral">{summary.minor} minor</span>
                <span className="statusBadge statusBadgeNeutral">{summary.info} info</span>
              </div>

              {groups.length === 0 && <p className="chatEmpty">No clashes found. Clean model!</p>}

              <div className="clashGroupList">
                {groups.map((group) => (
                  <ClashGroupRow
                    key={group.id}
                    group={group}
                    reviews={reviews}
                    onSelect={onSelectClash}
                    onSetReview={onSetReview}
                  />
                ))}
              </div>

              <label className="chatLabel" htmlFor="clash-author">Your email (BCF author)</label>
              <input
                id="clash-author"
                className="chatInput"
                value={author}
                onChange={(e) => {
                  setAuthor(e.target.value);
                  try {
                    localStorage.setItem(AUTHOR_STORAGE_KEY, e.target.value);
                  } catch {
                    // ignore storage failures
                  }
                }}
                placeholder="you@company.com"
              />
              <div className="modalActions">
                <button type="button" className="uploadButton uploadButtonPrimary" onClick={() => onExportBcf(author)}>
                  Export clashes to BCF
                </button>
              </div>
            </>
          )}
        </div>
    </div>
  );
}
