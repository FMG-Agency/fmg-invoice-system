type ScopeDetails = { inputs: string[]; outputs: string[] };
type WorkOrderTextDraft = {
  bundles: ScopeDetails[];
  addons: ScopeDetails[];
  contentReferences: string[];
};

// Keep unfinished words and blank lines while the user is still typing.
export function draftDetailLines(value: string): string[] {
  return value.split(/\r?\n/);
}

function savedLines(lines: string[]): string[] {
  return lines.map((line) => line.trim()).filter(Boolean);
}

// Normalize list entries only at submission, without changing the editable draft.
export function prepareWorkOrderDraft<T extends WorkOrderTextDraft>(draft: T) {
  return {
    ...draft,
    bundles: draft.bundles.map((bundle) => ({
      ...bundle,
      inputs: savedLines(bundle.inputs),
      outputs: savedLines(bundle.outputs),
    })),
    addons: draft.addons.map((addon) => ({
      ...addon,
      inputs: savedLines(addon.inputs),
      outputs: savedLines(addon.outputs),
    })),
    contentReferences: savedLines(draft.contentReferences),
  };
}
