// Monaco réduit à ce dont l'éditeur de requêtes a besoin, chargé à la demande.
import * as monaco from 'monaco-editor/editor/editor.api.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
// Liste calquée sur editor.main.js : les « features/*/register.js » n'activent pas tout (suggestions notamment).
import 'monaco-editor/features/codicon/register.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/browser/widget/codeEditor/codeEditorWidget.js';
import 'monaco-editor/editor/common/standaloneStrings.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/caretOperations/browser/caretOperations.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/languages/definitions/sql/register.js';
import 'monaco-editor/languages/features/json/register.js';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker.js?worker';
import type { TableColumns } from '@ologicdb/shared/model';

self.MonacoEnvironment = { getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()) };

const KEYWORDS = 'select from where join left inner on group by order having limit offset insert into values update set delete and or not null like in between distinct as count sum avg min max'.split(' ');

/** Tables connues de chaque éditeur ouvert. */
export const schemas = new WeakMap<monaco.editor.ITextModel, TableColumns[]>();

monaco.languages.registerCompletionItemProvider('sql', {
  triggerCharacters: ['.'],
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const item = (label: string, kind: monaco.languages.CompletionItemKind, detail?: string) => ({ label, kind, detail, insertText: label, range });
    const tables = schemas.get(model) ?? [];
    const columns = new Map<string, string>();
    for (const t of tables) for (const c of t.columns) columns.set(c, t.name);
    return {
      suggestions: [
        ...tables.map((t) => item(t.name, monaco.languages.CompletionItemKind.Class, t.schema)),
        ...[...new Set(tables.flatMap((t) => (t.schema ? [t.schema] : [])))].map((s) => item(s, monaco.languages.CompletionItemKind.Module)),
        ...[...columns].map(([c, table]) => item(c, monaco.languages.CompletionItemKind.Field, table)),
        ...KEYWORDS.map((k) => item(k, monaco.languages.CompletionItemKind.Keyword)),
      ],
    };
  },
});

/** Opérateurs et champs proposés dans chaque éditeur JSON ouvert. */
export const jsonWords = new WeakMap<monaco.editor.ITextModel, string[]>();

monaco.languages.registerCompletionItemProvider('json', {
  triggerCharacters: ['"', '$', '.'],
  provideCompletionItems(model, position) {
    // Le « mot » de Monaco exclut « $ » et le point, qui font partie de ces noms.
    const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
    const typed = /[$\w.]*$/.exec(before)![0];
    const range = new monaco.Range(position.lineNumber, position.column - typed.length, position.lineNumber, position.column);
    return {
      suggestions: (jsonWords.get(model) ?? []).map((word) => ({
        label: word,
        kind: word.startsWith('$') ? monaco.languages.CompletionItemKind.Operator : monaco.languages.CompletionItemKind.Field,
        insertText: word,
        range,
      })),
    };
  },
});

export { monaco };
