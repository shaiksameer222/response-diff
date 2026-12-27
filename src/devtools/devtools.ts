import { ext } from '../shared/browserApi';

if (ext?.devtools?.panels?.create) {
  ext.devtools.panels.create(
    'Response Differ',
    '/icons/icon-16.png',
    'devtools-panel.html',
  );
}
