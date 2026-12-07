export const getNotesPreview = (notes: string, limit = 50) =>
  notes.length > limit ? `${notes.slice(0, limit)}…` : notes;
