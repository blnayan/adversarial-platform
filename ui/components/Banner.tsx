// Demo-build banner. Visible on every page. Spelled out explicitly so a
// reviewer / CISO never thinks the auth in front of /findings/:id/approve
// is real — slice 3.3 + slice 4.0 ship without a real identity layer.
//
// When real auth lands, remove this component.

export function DemoBanner() {
  return (
    <div
      role="note"
      aria-label="demo build notice"
      className="bg-amber-100 text-amber-900 border-b border-amber-300 px-4 py-2 text-sm dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-900"
    >
      <strong>Demo build:</strong>{" "}
      no authentication layer. Approver identity is whatever you type into the
      form (persisted in localStorage). Production deploy needs real RBAC —
      tracked as Phase&nbsp;4+ debt in <code>BUILDPLAN.md</code>.
    </div>
  );
}
