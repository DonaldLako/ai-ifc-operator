/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';

const AUTHOR_STORAGE_KEY = 'ifc-lite-viewer:bcf-author';

const TOPIC_TYPE_OPTIONS = ['Issue', 'Clash', 'Request', 'Fault', 'Info', 'Comment', 'Error', 'Warning'];
const TOPIC_STATUS_OPTIONS = ['Open', 'In Progress', 'Resolved', 'Closed', 'Reopened'];
const PRIORITY_OPTIONS = ['Critical', 'High', 'Normal', 'Low', 'Undefined'];

export type NewTicketFields = {
  title: string;
  description: string;
  topicType: string;
  topicStatus: string;
  priority: string;
  stage: string;
  labels: string;
  assignedTo: string;
  dueDate: string;
  author: string;
  comment: string;
};

function loadStoredAuthor(): string {
  try {
    return localStorage.getItem(AUTHOR_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export default function BcfCreatePanel({
  selectedCount,
  snapshotDataUrl,
  onCreate,
  onClose,
}: {
  selectedCount: number;
  snapshotDataUrl: string | null;
  onCreate: (fields: NewTicketFields) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [topicType, setTopicType] = useState('Issue');
  const [topicStatus, setTopicStatus] = useState('Open');
  const [priority, setPriority] = useState('Normal');
  const [stage, setStage] = useState('');
  const [labels, setLabels] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [author, setAuthor] = useState(loadStoredAuthor);
  const [comment, setComment] = useState('');

  const submit = () => {
    if (!title.trim()) return;
    try {
      localStorage.setItem(AUTHOR_STORAGE_KEY, author);
    } catch {
      // ignore storage failures
    }
    onCreate({ title, description, topicType, topicStatus, priority, stage, labels, assignedTo, dueDate, author, comment });
  };

  return (
    <div className="modalCard modalCardFloating">
      <div className="chatHeader">
        <p className="label">New BCF ticket</p>
        <button type="button" className="iconButton" onClick={onClose} aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
          </svg>
        </button>
      </div>

        <form
          className="modalBody"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="viewpointPreview">
            {snapshotDataUrl ? (
              <img src={snapshotDataUrl} alt="Current view snapshot" className="viewpointThumb" />
            ) : (
              <div className="viewpointThumb viewpointThumbEmpty" />
            )}
            <p className="chatHint">
              This ticket will capture the current camera view
              {selectedCount > 0 ? ' and ' + selectedCount + ' selected element(s)' : ''} as its viewpoint.
            </p>
          </div>

          <label className="chatLabel" htmlFor="bcf-title">Title *</label>
          <input
            id="bcf-title"
            className="chatInput"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            autoFocus
          />

          <label className="chatLabel" htmlFor="bcf-description">Description</label>
          <textarea
            id="bcf-description"
            className="chatInput modalTextarea"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="modalFieldGrid">
            <div>
              <label className="chatLabel" htmlFor="bcf-type">Type</label>
              <input
                id="bcf-type"
                className="chatInput"
                list="bcf-type-options"
                value={topicType}
                onChange={(e) => setTopicType(e.target.value)}
              />
              <datalist id="bcf-type-options">
                {TOPIC_TYPE_OPTIONS.map((opt) => <option key={opt} value={opt} />)}
              </datalist>
            </div>
            <div>
              <label className="chatLabel" htmlFor="bcf-status">Status</label>
              <input
                id="bcf-status"
                className="chatInput"
                list="bcf-status-options"
                value={topicStatus}
                onChange={(e) => setTopicStatus(e.target.value)}
              />
              <datalist id="bcf-status-options">
                {TOPIC_STATUS_OPTIONS.map((opt) => <option key={opt} value={opt} />)}
              </datalist>
            </div>
            <div>
              <label className="chatLabel" htmlFor="bcf-priority">Priority</label>
              <input
                id="bcf-priority"
                className="chatInput"
                list="bcf-priority-options"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
              <datalist id="bcf-priority-options">
                {PRIORITY_OPTIONS.map((opt) => <option key={opt} value={opt} />)}
              </datalist>
            </div>
            <div>
              <label className="chatLabel" htmlFor="bcf-stage">Stage</label>
              <input id="bcf-stage" className="chatInput" value={stage} onChange={(e) => setStage(e.target.value)} />
            </div>
          </div>

          <label className="chatLabel" htmlFor="bcf-labels">Labels (comma-separated)</label>
          <input
            id="bcf-labels"
            className="chatInput"
            value={labels}
            onChange={(e) => setLabels(e.target.value)}
            placeholder="clash, structural, urgent"
          />

          <div className="modalFieldGrid">
            <div>
              <label className="chatLabel" htmlFor="bcf-assigned">Assigned to</label>
              <input
                id="bcf-assigned"
                className="chatInput"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                placeholder="name@company.com"
              />
            </div>
            <div>
              <label className="chatLabel" htmlFor="bcf-due">Due date</label>
              <input
                id="bcf-due"
                type="date"
                className="chatInput"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>
          </div>

          <label className="chatLabel" htmlFor="bcf-author">Your email (author)</label>
          <input
            id="bcf-author"
            className="chatInput"
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            placeholder="you@company.com"
          />

          <label className="chatLabel" htmlFor="bcf-comment">Initial comment (optional)</label>
          <textarea
            id="bcf-comment"
            className="chatInput modalTextarea"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />

          <div className="modalActions">
            <button type="button" className="uploadButton" onClick={onClose}>Cancel</button>
            <button type="submit" className="uploadButton uploadButtonPrimary" disabled={!title.trim()}>
              Create ticket
            </button>
          </div>
        </form>
    </div>
  );
}
