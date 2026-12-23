import React, { useEffect, useRef, useState } from 'react';
import { buildTooltipProps, type TooltipHostMode } from '../../api/TooltipHostContext';
import { MAX_SITE_TITLE_LENGTH } from '../../core/types';
import { isComposingEvent } from '../workspaceEvents';

export interface WorkspaceTitleEditorProps {
  workspaceTitle: string;
  editable: boolean;
  tooltipMode: TooltipHostMode;
  onCommitSiteTitle: (value: string) => void;
}

export const WorkspaceTitleEditor: React.FC<WorkspaceTitleEditorProps> = ({
  workspaceTitle,
  editable,
  tooltipMode,
  onCommitSiteTitle,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleComposingRef = useRef(false);
  const cancelTitleRef = useRef(false);
  const pendingTitleBlurRef = useRef(false);

  useEffect(() => {
    if (!editingTitle || !editable) {
      titleComposingRef.current = false;
      pendingTitleBlurRef.current = false;
      cancelTitleRef.current = false;
      if (!editable && editingTitle) {
        setEditingTitle(false);
      }
      return;
    }
    const input = titleInputRef.current;
    if (input) {
      input.focus?.();
      input.select?.();
    }
  }, [editingTitle, editable]);

  const startEditTitle = () => {
    if (!editable) return;
    cancelTitleRef.current = false;
    titleComposingRef.current = false;
    pendingTitleBlurRef.current = false;
    setTitleDraft(workspaceTitle);
    setEditingTitle(true);
  };

  const commit = (raw: string) => {
    setEditingTitle(false);
    onCommitSiteTitle(raw);
  };

  if (editable && editingTitle) {
    return (
      <input
        ref={titleInputRef}
        type="text"
        className="sb-title-input sb-hose-title-input"
        aria-label="Workspace title"
        maxLength={MAX_SITE_TITLE_LENGTH}
        value={titleDraft}
        autoFocus
        onChange={e => setTitleDraft(e.target.value)}
        onCompositionStart={() => {
          titleComposingRef.current = true;
        }}
        onCompositionEnd={e => {
          titleComposingRef.current = false;
          if (pendingTitleBlurRef.current) {
            pendingTitleBlurRef.current = false;
            if (cancelTitleRef.current) {
              cancelTitleRef.current = false;
              setEditingTitle(false);
              return;
            }
            commit(e.currentTarget.value);
          }
        }}
        onBlur={e => {
          if (titleComposingRef.current) {
            pendingTitleBlurRef.current = true;
            return;
          }
          if (cancelTitleRef.current) {
            cancelTitleRef.current = false;
            setEditingTitle(false);
            return;
          }
          commit(e.target.value);
        }}
        onKeyDown={e => {
          if (titleComposingRef.current || isComposingEvent(e)) {
            if (e.key === 'Escape') {
              e.stopPropagation();
              e.nativeEvent?.stopPropagation?.();
            }
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            cancelTitleRef.current = true;
            e.stopPropagation();
            e.nativeEvent?.stopPropagation?.();
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className="sb-title-trigger sb-hose-proj-title-btn"
      {...buildTooltipProps(tooltipMode, {
        ariaLabel: 'Rename workspace',
        title: 'Click to rename workspace',
      })}
      onClick={startEditTitle}
    >
      <span className="sb-title-text">{workspaceTitle}</span>
    </button>
  );
};
