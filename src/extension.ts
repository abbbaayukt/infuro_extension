import * as path from 'path';
import * as vscode from 'vscode';
import {
  ensureWorkspaceConfig,
  getWorkspaceConfigPath,
} from './modules';
import { InfuroDevViewProvider } from './panel';

export function activate(context: vscode.ExtensionContext): void {
  try {
    ensureWorkspaceConfig(context.extensionPath);
  } catch {
    // Workspace may not be open yet
  }

  const provider = new InfuroDevViewProvider(context, context.extensionUri);

  context.subscriptions.push(
    { dispose: () => provider.dispose() },
    vscode.window.registerWebviewViewProvider(
      InfuroDevViewProvider.viewType,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  context.subscriptions.push(
    vscode.window.onDidOpenTerminal(() => provider.refreshStatus()),
    vscode.window.onDidCloseTerminal(() => provider.refreshStatus()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('infuroDevRunner.open', async () => {
      await vscode.commands.executeCommand('infuroDevRunner.panel.focus');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('infuroDevRunner.startSelected', () =>
      provider.start(),
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('infuroDevRunner.stopAll', () =>
      provider.stop(),
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('infuroDevRunner.reloadConfig', async () => {
      await provider.reload(false);
      vscode.window.showInformationMessage(
        'Infuro Dev: config reloaded (selections kept).',
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('infuroDevRunner.openConfig', async () => {
      try {
        const configPath = ensureWorkspaceConfig(context.extensionPath);
        const doc = await vscode.workspace.openTextDocument(configPath);
        await vscode.window.showTextDocument(doc);
      } catch (e: any) {
        vscode.window.showErrorMessage(e?.message || String(e));
      }
    }),
  );

  const cfgPath = getWorkspaceConfigPath();
  if (cfgPath) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        path.dirname(cfgPath),
        path.basename(cfgPath),
      ),
    );
    watcher.onDidChange(() => {
      void provider.reload(false);
    });
    watcher.onDidCreate(() => {
      void provider.reload(false);
    });
    context.subscriptions.push(watcher);
  }
}

export function deactivate(): void {
  // terminals left running intentionally
}
