'use client';

export interface CoachPlaceholderSlotProps {
  open: boolean;
  onClose: () => void;
}

export function CoachPlaceholderSlot({ open, onClose }: CoachPlaceholderSlotProps) {
  if (!open) {
    return null;
  }

  return (
    <aside className="coach-slot" aria-label="Future Phase 2 AI Coach Slot">
      <div className="coach-slot-header">
        <span>Socratic Coach</span>
        <span className="pill pill-neutral">Phase 2</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close slot"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="coach-slot-body">
        <p className="muted">
          Reserved layout slot for Phase 2 Socratic Mentor (B2C) / Simulated Stakeholder
          (B2B). Coming in Phase 2.
        </p>
      </div>
    </aside>
  );
}
