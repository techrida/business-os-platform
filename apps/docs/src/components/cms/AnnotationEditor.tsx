'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import type { AnnotationBox, ShotSpec } from '@/lib/docs-schema';

import styles from './cms.module.css';
import { CloseIcon, PlusIcon, TrashIcon } from './icons';

type ArrowDirection = AnnotationBox['arrow'];

interface DragState {
  mode: 'draw' | 'move';
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  boxId?: string;
  originX?: number;
  originY?: number;
}

function roundPct(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPct(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function makeAnnotationId(): string {
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function arrowClassName(arrow: ArrowDirection): string | null {
  switch (arrow) {
    case 'top':
      return styles.annotArrowTop ?? null;
    case 'right':
      return styles.annotArrowRight ?? null;
    case 'bottom':
      return styles.annotArrowBottom ?? null;
    case 'left':
      return styles.annotArrowLeft ?? null;
    case 'none':
    default:
      return null;
  }
}

interface AnnotationEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shot: ShotSpec;
  onSave: (updated: ShotSpec) => void;
}

export function AnnotationEditor({ open, onOpenChange, shot, onSave }: AnnotationEditorProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationBox[]>(shot.annotations);
  const [spotlightScrim, setSpotlightScrim] = useState<boolean>(shot.spotlightScrim);
  const [selectedId, setSelectedId] = useState<string | null>(shot.annotations[0]?.id ?? null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [liveMessage, setLiveMessage] = useState<string>('');

  useEffect(() => {
    if (open) {
      setAnnotations(shot.annotations.map((box) => ({ ...box })));
      setSpotlightScrim(shot.spotlightScrim);
      setSelectedId(shot.annotations[0]?.id ?? null);
      setDrag(null);
    }
  }, [open, shot]);

  function getPointerPct(event: ReactPointerEvent<HTMLElement>): { x: number; y: number } | null {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampPct(((event.clientX - rect.left) / rect.width) * 100, 0, 100),
      y: clampPct(((event.clientY - rect.top) / rect.height) * 100, 0, 100),
    };
  }

  function handleStagePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const pt = getPointerPct(event);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      mode: 'draw',
      startX: pt.x,
      startY: pt.y,
      currentX: pt.x,
      currentY: pt.y,
    });
  }

  function handleBoxPointerDown(event: ReactPointerEvent<HTMLDivElement>, box: AnnotationBox) {
    event.stopPropagation();
    if (event.button !== 0) return;
    const pt = getPointerPct(event);
    if (!pt) return;
    setSelectedId(box.id);
    stageRef.current?.setPointerCapture(event.pointerId);
    setDrag({
      mode: 'move',
      startX: pt.x,
      startY: pt.y,
      currentX: pt.x,
      currentY: pt.y,
      boxId: box.id,
      originX: box.xPct,
      originY: box.yPct,
    });
  }

  function handleStagePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag) return;
    const pt = getPointerPct(event);
    if (!pt) return;

    if (
      drag.mode === 'move' &&
      drag.boxId &&
      drag.originX !== undefined &&
      drag.originY !== undefined
    ) {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      setAnnotations((prev) =>
        prev.map((box) => {
          if (box.id !== drag.boxId) return box;
          const nextX = roundPct(clampPct(drag.originX! + dx, 0, 100 - box.wPct));
          const nextY = roundPct(clampPct(drag.originY! + dy, 0, 100 - box.hPct));
          return { ...box, xPct: nextX, yPct: nextY };
        }),
      );
      return;
    }

    setDrag((prev) => (prev ? { ...prev, currentX: pt.x, currentY: pt.y } : null));
  }

  function handleStagePointerUp() {
    if (!drag) return;

    if (drag.mode === 'draw') {
      const xPct = roundPct(Math.min(drag.startX, drag.currentX));
      const yPct = roundPct(Math.min(drag.startY, drag.currentY));
      const wPct = roundPct(Math.abs(drag.currentX - drag.startX));
      const hPct = roundPct(Math.abs(drag.currentY - drag.startY));

      if (wPct >= 1.5 && hPct >= 1.5) {
        const maxStep = annotations.reduce((max, item) => Math.max(max, item.stepNumber ?? 0), 0);
        const nextStep = maxStep + 1;
        const newBox: AnnotationBox = {
          id: makeAnnotationId(),
          stepNumber: nextStep,
          label: `Highlight ${nextStep}`,
          xPct,
          yPct,
          wPct: Math.max(0.5, Math.min(100 - xPct, wPct)),
          hPct: Math.max(0.5, Math.min(100 - yPct, hPct)),
          arrow: 'none',
          spotlight: false,
        };
        setAnnotations((prev) => [...prev, newBox]);
        setSelectedId(newBox.id);
      }
    }

    setDrag(null);
  }

  type AnnotationPatch = Partial<Omit<AnnotationBox, 'stepNumber'>> & {
    stepNumber?: number | undefined;
  };

  function updateBox(id: string, patch: AnnotationPatch) {
    setAnnotations((prev) =>
      prev.map((box) => {
        if (box.id !== id) return box;
        const { stepNumber: nextStep, ...rest } = patch;
        const merged: AnnotationBox = { ...box, ...rest };
        if ('stepNumber' in patch) {
          if (nextStep === undefined) {
            delete merged.stepNumber;
          } else {
            merged.stepNumber = nextStep;
          }
        }
        return merged;
      }),
    );
  }

  function addCenteredBox() {
    const maxStep = annotations.reduce((max, item) => Math.max(max, item.stepNumber ?? 0), 0);
    const nextStep = maxStep + 1;
    const offset = ((annotations.length % 5) - 2) * 3;
    const xPct = roundPct(clampPct(40 + offset, 2, 78));
    const yPct = roundPct(clampPct(40 + offset, 2, 78));
    const newBox: AnnotationBox = {
      id: makeAnnotationId(),
      stepNumber: nextStep,
      label: `Highlight ${nextStep}`,
      xPct,
      yPct,
      wPct: 20,
      hPct: 14,
      arrow: 'none',
      spotlight: false,
    };
    setAnnotations((prev) => [...prev, newBox]);
    setSelectedId(newBox.id);
    setLiveMessage(`Added annotation ${nextStep}: ${newBox.label}.`);
  }

  function deleteBox(id: string) {
    const removed = annotations.find((box) => box.id === id);
    setAnnotations((prev) => {
      const next = prev.filter((box) => box.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null);
      }
      return next;
    });
    if (removed) {
      setLiveMessage(`Deleted annotation ${removed.label}.`);
    }
  }

  function handleApply() {
    onSave({
      ...shot,
      spotlightScrim,
      annotations,
    });
    onOpenChange(false);
  }

  const selectedBox = annotations.find((box) => box.id === selectedId) ?? null;

  const draftRect =
    drag && drag.mode === 'draw'
      ? {
          left: Math.min(drag.startX, drag.currentX),
          top: Math.min(drag.startY, drag.currentY),
          width: Math.abs(drag.currentX - drag.startX),
          height: Math.abs(drag.currentY - drag.startY),
        }
      : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.dialogOverlay} />
        <Dialog.Content className={`${styles.dialogContent} ${styles.dialogContentWide}`}>
          <div className={styles.dialogHeader}>
            <div>
              <Dialog.Title className={styles.dialogTitle}>
                Interactive Annotation Editor
              </Dialog.Title>
              <Dialog.Description className={styles.dialogDescription}>
                Click and drag on the screenshot to draw Amber #d97706 focus rings. Click any box to
                edit its label, step number, arrow, or drag to reposition.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className={`${styles.btnGhost} ${styles.btnIcon}`}
                aria-label="Close annotation editor"
              >
                <CloseIcon size={18} />
              </button>
            </Dialog.Close>
          </div>

          <div className={styles.annotLayout}>
            <div className={styles.annotCanvasOuter}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  fontSize: 12,
                  color: '#334155',
                }}
              >
                <span>
                  Source: <code style={{ fontFamily: 'ui-monospace, monospace' }}>{shot.src}</code>
                </span>
                <label
                  htmlFor="ann-shot-scrim"
                  className={styles.checkboxLabel}
                  style={{ fontSize: 12 }}
                >
                  <input
                    id="ann-shot-scrim"
                    type="checkbox"
                    checked={spotlightScrim}
                    onChange={(e) => setSpotlightScrim(e.target.checked)}
                  />
                  <span>Shot spotlight scrim (22% slate)</span>
                </label>
              </div>

              <div
                ref={stageRef}
                className={styles.annotStage}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={handleStagePointerUp}
              >
                <img
                  src={shot.src}
                  alt={shot.alt || 'Screenshot annotation canvas'}
                  className={styles.annotImage}
                  draggable={false}
                />

                {spotlightScrim && <div className={styles.annotScrim} />}

                {annotations.map((box) => {
                  const isSelected = box.id === selectedId;
                  const arrowCls = arrowClassName(box.arrow);
                  return (
                    <div
                      key={box.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      aria-label={`Annotation ${box.stepNumber ?? ''} ${box.label}. Arrow keys move, Delete removes.`.trim()}
                      className={`${styles.annotBox} ${isSelected ? styles.annotBoxSelected : ''}`}
                      style={{
                        left: `${box.xPct}%`,
                        top: `${box.yPct}%`,
                        width: `${box.wPct}%`,
                        height: `${box.hPct}%`,
                      }}
                      onPointerDown={(e) => handleBoxPointerDown(e, box)}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 2 : 0.5;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedId(box.id);
                        } else if (e.key === 'Delete' || e.key === 'Backspace') {
                          e.preventDefault();
                          deleteBox(box.id);
                        } else if (e.key === 'ArrowLeft') {
                          e.preventDefault();
                          setSelectedId(box.id);
                          updateBox(box.id, {
                            xPct: roundPct(clampPct(box.xPct - step, 0, 100 - box.wPct)),
                          });
                        } else if (e.key === 'ArrowRight') {
                          e.preventDefault();
                          setSelectedId(box.id);
                          updateBox(box.id, {
                            xPct: roundPct(clampPct(box.xPct + step, 0, 100 - box.wPct)),
                          });
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSelectedId(box.id);
                          updateBox(box.id, {
                            yPct: roundPct(clampPct(box.yPct - step, 0, 100 - box.hPct)),
                          });
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSelectedId(box.id);
                          updateBox(box.id, {
                            yPct: roundPct(clampPct(box.yPct + step, 0, 100 - box.hPct)),
                          });
                        }
                      }}
                    >
                      {box.stepNumber !== undefined && (
                        <span className={styles.annotStepPill}>{box.stepNumber}</span>
                      )}
                      {isSelected && <span className={styles.annotLabelTag}>{box.label}</span>}
                      {arrowCls && <span className={`${styles.annotArrow} ${arrowCls}`} />}
                    </div>
                  );
                })}

                {draftRect && draftRect.width > 0.2 && draftRect.height > 0.2 && (
                  <div
                    className={styles.annotBoxDraft}
                    style={{
                      left: `${draftRect.left}%`,
                      top: `${draftRect.top}%`,
                      width: `${draftRect.width}%`,
                      height: `${draftRect.height}%`,
                    }}
                  />
                )}
              </div>
            </div>

            <aside className={styles.annotSidebar} aria-label="Annotation controls">
              <div role="status" aria-live="polite" className={styles.srOnly}>
                {liveMessage}
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                <strong style={{ fontSize: 13 }}>Annotations ({annotations.length})</strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className={`${styles.btnSecondary} ${styles.btnSmall}`}
                    onClick={addCenteredBox}
                  >
                    <PlusIcon size={13} />
                    <span>Add box</span>
                  </button>
                  {annotations.length > 0 && (
                    <button
                      type="button"
                      className={`${styles.btnGhost} ${styles.btnSmall}`}
                      onClick={() => {
                        setAnnotations([]);
                        setSelectedId(null);
                        setLiveMessage('Cleared all annotations.');
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>
              </div>

              {annotations.length === 0 ? (
                <div className={styles.alertInfo} style={{ fontSize: 12 }}>
                  Drag a rectangle on the screenshot, or click <strong>Add box</strong> for keyboard
                  placement.
                </div>
              ) : (
                <div className={styles.annotList}>
                  {annotations.map((box) => (
                    <div key={box.id} style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        aria-pressed={box.id === selectedId}
                        className={`${styles.annotListItem} ${
                          box.id === selectedId ? styles.annotListItemActive : ''
                        }`}
                        style={{ flex: 1, minWidth: 0 }}
                        onClick={() => setSelectedId(box.id)}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {box.stepNumber !== undefined ? `#${box.stepNumber} ` : ''}
                          {box.label}
                        </span>
                        <span className={styles.labelHint} style={{ flexShrink: 0 }}>
                          {box.wPct.toFixed(0)}×{box.hPct.toFixed(0)}%
                        </span>
                      </button>
                      <button
                        type="button"
                        className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                        onClick={() => deleteBox(box.id)}
                        aria-label={`Delete annotation ${box.label}`}
                        title="Delete box"
                      >
                        <TrashIcon size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {selectedBox && (
                <div className={styles.annotInspector}>
                  <strong style={{ fontSize: 13 }}>Selected Ring</strong>

                  <div className={styles.field}>
                    <label htmlFor="ann-label" className={styles.label}>
                      Label
                    </label>
                    <input
                      id="ann-label"
                      type="text"
                      maxLength={80}
                      value={selectedBox.label}
                      onChange={(e) => updateBox(selectedBox.id, { label: e.target.value })}
                      className={`${styles.input} ${styles.inputCompact}`}
                    />
                  </div>

                  <div className={styles.coordsGrid}>
                    <div className={styles.field}>
                      <label htmlFor="ann-step" className={styles.label}>
                        Step #
                      </label>
                      <input
                        id="ann-step"
                        type="number"
                        min={1}
                        max={99}
                        value={selectedBox.stepNumber ?? ''}
                        placeholder="None"
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            updateBox(selectedBox.id, { stepNumber: undefined });
                            return;
                          }
                          const num = Math.max(1, Math.min(99, Math.round(Number(raw))));
                          if (Number.isFinite(num)) {
                            updateBox(selectedBox.id, { stepNumber: num });
                          }
                        }}
                        className={`${styles.input} ${styles.inputCompact}`}
                      />
                    </div>

                    <div className={styles.field}>
                      <label htmlFor="ann-arrow" className={styles.label}>
                        Arrow
                      </label>
                      <select
                        id="ann-arrow"
                        value={selectedBox.arrow}
                        onChange={(e) =>
                          updateBox(selectedBox.id, {
                            arrow: e.target.value as ArrowDirection,
                          })
                        }
                        className={`${styles.select} ${styles.selectCompact}`}
                      >
                        <option value="none">None</option>
                        <option value="top">Top</option>
                        <option value="right">Right</option>
                        <option value="bottom">Bottom</option>
                        <option value="left">Left</option>
                      </select>
                    </div>
                  </div>

                  <label htmlFor="ann-box-spotlight" className={styles.checkboxLabel}>
                    <input
                      id="ann-box-spotlight"
                      type="checkbox"
                      checked={selectedBox.spotlight}
                      onChange={(e) => updateBox(selectedBox.id, { spotlight: e.target.checked })}
                    />
                    <span>Box spotlight emphasis</span>
                  </label>

                  <div className={styles.coordsGrid}>
                    <div className={styles.field}>
                      <label htmlFor="ann-x" className={styles.label}>
                        xPct (%)
                      </label>
                      <input
                        id="ann-x"
                        type="number"
                        step="0.1"
                        min={0}
                        max={100}
                        value={selectedBox.xPct}
                        onChange={(e) =>
                          updateBox(selectedBox.id, {
                            xPct: roundPct(clampPct(Number(e.target.value) || 0, 0, 100)),
                          })
                        }
                        className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="ann-y" className={styles.label}>
                        yPct (%)
                      </label>
                      <input
                        id="ann-y"
                        type="number"
                        step="0.1"
                        min={0}
                        max={100}
                        value={selectedBox.yPct}
                        onChange={(e) =>
                          updateBox(selectedBox.id, {
                            yPct: roundPct(clampPct(Number(e.target.value) || 0, 0, 100)),
                          })
                        }
                        className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="ann-w" className={styles.label}>
                        wPct (%)
                      </label>
                      <input
                        id="ann-w"
                        type="number"
                        step="0.1"
                        min={0.5}
                        max={100}
                        value={selectedBox.wPct}
                        onChange={(e) =>
                          updateBox(selectedBox.id, {
                            wPct: roundPct(clampPct(Number(e.target.value) || 0.5, 0.5, 100)),
                          })
                        }
                        className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="ann-h" className={styles.label}>
                        hPct (%)
                      </label>
                      <input
                        id="ann-h"
                        type="number"
                        step="0.1"
                        min={0.5}
                        max={100}
                        value={selectedBox.hPct}
                        onChange={(e) =>
                          updateBox(selectedBox.id, {
                            hPct: roundPct(clampPct(Number(e.target.value) || 0.5, 0.5, 100)),
                          })
                        }
                        className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                      />
                    </div>
                  </div>
                </div>
              )}
            </aside>
          </div>

          <div className={styles.dialogFooter} style={{ marginTop: 0 }}>
            <Dialog.Close asChild>
              <button type="button" className={styles.btnSecondary}>
                Cancel
              </button>
            </Dialog.Close>
            <button type="button" className={styles.btnAmber} onClick={handleApply}>
              Apply annotations ({annotations.length})
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
