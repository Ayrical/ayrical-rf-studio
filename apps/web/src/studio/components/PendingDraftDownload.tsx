/** An explicit escape hatch when cloud reads or the planner view fail. */
export function PendingDraftDownload({ serializedDraft }: { serializedDraft: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        const url = URL.createObjectURL(new Blob([serializedDraft], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = "pending-draft.rfstudio.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}
    >
      Download pending draft
    </button>
  );
}
