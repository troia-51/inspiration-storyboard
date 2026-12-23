import { FuzzySuggestModal, normalizePath, type Plugin, type TFile } from 'obsidian';
import { isStoryboardMarkdownPath } from '../core/storyboardMarkdown';

export function normalizeVaultFilePath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!cleaned) return '';
  const path = normalizePath(cleaned);
  return !path || path === '.' ? '' : path;
}

export function openVaultFilePicker(app: Plugin['app']): Promise<string | null> {
  if (typeof FuzzySuggestModal !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    class VaultFilePickerModal extends FuzzySuggestModal<TFile> {
      private readonly files: TFile[];
      private resolved = false;

      constructor() {
        super(app);
        const configPrefix = normalizePath(app.vault.configDir || '.obsidian') + '/';
        this.files = app.vault
          .getFiles()
          .filter(file => !file.path.startsWith(configPrefix) && !isStoryboardMarkdownPath(file.path))
          .sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0));
        this.setPlaceholder('Link a local Vault note or file (.md, .pdf, image)…');
      }

      getItems(): TFile[] {
        return this.files;
      }

      getItemText(file: TFile): string {
        return file.path;
      }

      renderSuggestion(match: { item: TFile }, el: HTMLElement): void {
        const file = match.item;
        el.createDiv({ text: file.basename + (file.extension === 'md' ? '' : `.${file.extension}`) });
        el.createEl('small', { text: file.path, cls: 'sb-picker-subpath' });
      }

      onChooseItem(file: TFile): void {
        this.resolved = true;
        resolve(normalizePath(file.path));
      }

      onClose(): void {
        super.onClose();
        window.setTimeout(() => {
          if (!this.resolved) resolve(null);
        }, 0);
      }
    }

    new VaultFilePickerModal().open();
  });
}
