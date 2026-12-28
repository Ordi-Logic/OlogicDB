import { useEffect, useRef } from 'react';
import type { TableColumns } from '@ologicdb/shared/model';
import { jsonWords, monaco, schemas } from './monaco';

const isDark = () => {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};

interface Props {
  initial: string;
  language: 'sql' | 'json';
  tables: TableColumns[];
  label: string;
  /** JSON : mots proposés à l'autocomplétion. */
  completions?: string[];
  onChange: (value: string) => void;
  /** Ctrl+Entrée : la sélection, ou tout le texte. */
  onRun: (text: string) => void;
  handle: { current: { text: () => string; setValue: (v: string) => void } | null };
}

export default function CodeEditor({ initial, language, tables, completions, label, onChange, onRun, handle }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  // Les rappels changent à chaque rendu ; l'éditeur, lui, n'est créé qu'une fois.
  const callbacks = useRef({ onChange, onRun });
  callbacks.current = { onChange, onRun };

  useEffect(() => {
    const instance = monaco.editor.create(host.current!, {
      value: initial,
      language,
      ariaLabel: label,
      theme: isDark() ? 'vs-dark' : 'vs',
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
      tabSize: 2,
    });
    editor.current = instance;
    const text = () => {
      const selection = instance.getSelection();
      const selected = selection && !selection.isEmpty() ? instance.getModel()!.getValueInRange(selection) : '';
      return selected || instance.getValue();
    };
    // Une modification ordinaire : Ctrl+Z retrouve le texte remplacé.
    const setValue = (v: string) => {
      instance.pushUndoStop();
      instance.executeEdits('replace', [{ range: instance.getModel()!.getFullModelRange(), text: v }]);
      instance.pushUndoStop();
    };
    handle.current = { text, setValue };
    instance.onDidChangeModelContent(() => callbacks.current.onChange(instance.getValue()));
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => callbacks.current.onRun(text()));

    const retheme = () => monaco.editor.setTheme(isDark() ? 'vs-dark' : 'vs');
    const observer = new MutationObserver(retheme);
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', retheme);

    return () => {
      observer.disconnect();
      media.removeEventListener('change', retheme);
      handle.current = null;
      instance.getModel()?.dispose();
      instance.dispose();
    };
  }, []);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model) schemas.set(model, tables);
  }, [tables]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model && completions) jsonWords.set(model, completions);
  }, [completions]);

  return <div className="code-editor" ref={host} />;
}
