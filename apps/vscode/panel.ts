import * as v from 'vscode';
import { randomBytes } from 'node:crypto';

export class Panel implements v.WebviewViewProvider {
  private view?: v.WebviewView;
  private current: unknown;
  constructor(
    private readonly context: v.ExtensionContext,
    private readonly onAction: (action: string, id: string) => void,
  ) {}
  update(data: unknown) {
    this.current = data;
    if (this.view) void this.view.webview.postMessage(data);
  }
  resolveWebviewView(view: v.WebviewView) {
    this.view = view;
    const webview = view.webview;
    const folder = v.Uri.joinPath(this.context.extensionUri, 'media');
    webview.options = { enableScripts: true, localResourceRoots: [folder] };
    const file = (name: string) => webview.asWebviewUri(v.Uri.joinPath(folder, name)).toString();
    const nonce = randomBytes(20).toString('hex');
    const listener = webview.onDidReceiveMessage((msg) => {
      if (!msg || typeof msg.action !== 'string' || msg.action.length > 32) return;
      if (msg.action === 'ready') {
        void webview.postMessage(this.current);
        return;
      }
      if (msg.id != null && (typeof msg.id !== 'string' || msg.id.length > 128)) return;
      this.onAction(msg.action, msg.id ?? '');
    });
    view.onDidDispose(() => {
      listener.dispose();
      if (this.view === view) this.view = undefined;
    });
    webview.html =
      '<!doctype html><html lang="en"><head><meta charset="UTF-8">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src ' +
      webview.cspSource +
      "; script-src 'nonce-" +
      nonce +
      "'; base-uri 'none'; form-action 'none'\">" +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<link rel="stylesheet" href="' +
      file('panel.css') +
      '"><title>DeepReview</title></head>' +
      '<body><main id="root"></main><script nonce="' +
      nonce +
      '" src="' +
      file('panel.js') +
      '"></script></body></html>';
  }
}
