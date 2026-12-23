import { PluginSettingTab, Setting, normalizePath, type Plugin } from 'obsidian';
import { DEFAULT_OBSIDIAN_SETTINGS, type ObsidianStoryboardSettings } from './vaultAdapter';

export function mergeSettings(raw: unknown): ObsidianStoryboardSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_OBSIDIAN_SETTINGS);
  }
  const obj = raw as Partial<ObsidianStoryboardSettings>;
  return {
    boardsFolder:
      typeof obj.boardsFolder === 'string' && obj.boardsFolder.trim()
        ? normalizePath(obj.boardsFolder.trim())
        : DEFAULT_OBSIDIAN_SETTINGS.boardsFolder,
    attachmentsFolder:
      typeof obj.attachmentsFolder === 'string' && obj.attachmentsFolder.trim()
        ? normalizePath(obj.attachmentsFolder.trim())
        : DEFAULT_OBSIDIAN_SETTINGS.attachmentsFolder,
    autoOpenStoryboardMarkdown:
      typeof obj.autoOpenStoryboardMarkdown === 'boolean'
        ? obj.autoOpenStoryboardMarkdown
        : DEFAULT_OBSIDIAN_SETTINGS.autoOpenStoryboardMarkdown,
    site: {
      ...DEFAULT_OBSIDIAN_SETTINGS.site,
      ...(obj.site && typeof obj.site === 'object' ? obj.site : {}),
    },
    inbox: Array.isArray(obj.inbox) ? obj.inbox : [],
  };
}

interface StoryboardSettingsHost extends Plugin {
  settings: ObsidianStoryboardSettings;
  updateSettings(updater: (latest: ObsidianStoryboardSettings) => ObsidianStoryboardSettings): Promise<void>;
}

export class InspirationStoryboardSettingTab extends PluginSettingTab {
  private readonly plugin: StoryboardSettingsHost;

  constructor(app: Plugin['app'], plugin: StoryboardSettingsHost) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Inspiration Storyboard' });

    new Setting(containerEl)
      .setName('Storyboards folder')
      .setDesc('Vault folder where .storyboard.md files are stored (Excalidraw-style 1 file per board).')
      .addText(text =>
        text
          .setPlaceholder('Storyboard')
          .setValue(this.plugin.settings.boardsFolder)
          .onChange(async value => {
            const clean = value.trim() || 'Storyboard';
            await this.plugin.updateSettings(latest => ({
              ...latest,
              boardsFolder: normalizePath(clean),
            }));
          }),
      );

    new Setting(containerEl)
      .setName('Attachments subfolder')
      .setDesc('Vault folder where clipped avatars, tweet photos, and pasted screenshots are cached locally.')
      .addText(text =>
        text
          .setPlaceholder('Attachment transfer🚒/Storyboard')
          .setValue(this.plugin.settings.attachmentsFolder)
          .onChange(async value => {
            const clean = value.trim() || 'Attachment transfer🚒/Storyboard';
            await this.plugin.updateSettings(latest => ({
              ...latest,
              attachmentsFolder: normalizePath(clean),
            }));
          }),
      );

    new Setting(containerEl)
      .setName('Auto-open .storyboard.md files in Storyboard View')
      .setDesc('Automatically render .storyboard.md notes as interactive canvases when opened (just like Excalidraw).')
      .addToggle(toggle =>
        toggle
          .setValue(this.plugin.settings.autoOpenStoryboardMarkdown)
          .onChange(async value => {
            await this.plugin.updateSettings(latest => ({
              ...latest,
              autoOpenStoryboardMarkdown: value,
            }));
          }),
      );
  }
}
