'use client';

export function WorkspaceSkeleton() {
  return (
    <div
      className="loading-skeleton"
      aria-busy="true"
      aria-label="Loading workspace"
    >
      <div className="skel-sidebar">
        <div className="skel-bar w-60" />
        <div className="skel-bar w-80" />
        <div className="skel-bar w-70" />
        <div className="skel-bar w-50" />
        <div className="skel-bar w-85" />
      </div>
      <div className="skel-editor">
        <div className="skel-tabs">
          <div className="skel-bar w-20" />
          <div className="skel-bar w-20" />
        </div>
        <div className="skel-lines">
          <div className="skel-bar w-45" />
          <div className="skel-bar w-70" />
          <div className="skel-bar w-60" />
          <div className="skel-bar w-80" />
          <div className="skel-bar w-50" />
          <div className="skel-bar w-65" />
        </div>
      </div>
    </div>
  );
}
