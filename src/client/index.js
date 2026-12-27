import React from 'react';
import { h, Styles, ToastHost } from './common.js';
import { createController, PANEL_ID } from './controller.js';
import { WorkspaceModal } from './modal.js';
import { MainPanel } from './main-panel.js';
import { NS, flatZh, flatEn } from './locales.js';

const PACKAGE_ID = 'dsh-focused-workspaces';
const MENU_ICON_KEY = `${PACKAGE_ID}.menu-icon`;

function MenuGlyph() {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M2.5 4.5h11M2.5 8h7M2.5 11.5h9' }),
    h('circle', { cx: '12.5', cy: '10.5', r: '2.2' }),
  );
}

function SidebarGlyph({ size = 16 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 4 }),
    h('path', { d: 'M8 8h8M8 12h5M8 16h3' }),
    h('circle', { cx: '16.5', cy: '15.5', r: '2.2' }),
  );
}

function selectFocusedPanel(ctx) {
  try { ctx.get('layout')?.selectPanel(PANEL_ID); } catch { /* layout service unavailable */ }
}

const plugin = {
  inject: ['slots', 'locale'],
  apply(ctx) {
    const controller = createController();
    ctx.effect(() => () => controller.dispose(), `${PACKAGE_ID}: controller`);

    ctx.effect(() => {
      const a = ctx.locale.register(NS, { zh: flatZh, en: flatEn });
      return () => a?.();
    }, `${PACKAGE_ID}: locale`);

    ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
      name: 'contextMenu.icon',
      key: MENU_ICON_KEY,
    }, MenuGlyph));

    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: PACKAGE_ID,
      locale: NS,
      inject: () => ({ dialogStore: controller.dialog, controller }),
    }, function FocusOverlayEntry(props) {
      return h(React.Fragment, null,
        h(Styles),
        h(ToastHost, { controller: props.controller, t: props.t }),
        h(WorkspaceModal, { store: props.dialogStore, controller: props.controller, t: props.t, selectPanel: () => selectFocusedPanel(ctx) }),
      );
    }));

    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 20,
      label: () => ctx.locale.bind(NS)('panel'),
      locale: NS,
    }, SidebarGlyph));

    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
      inject: () => ({ controller }),
    }, function FocusMainEntry(props) {
      return h(MainPanel, { controller: props.controller, t: props.t });
    }));

    ctx.inject(['contextMenus', 'slots', 'locale'], (scope) => {
      scope.effect(() => scope.contextMenus.register({
        id: `${PACKAGE_ID}.workspace-menu`,
        target: 'workspace',
        order: 250,
        resolve: ({ workspaceId, path, displayTitle } = {}) => {
          if (!workspaceId) return [];
          return [{
            id: 'focus-rules',
            label: scope.locale.bind(NS)('menu'),
            icon: { key: MENU_ICON_KEY },
            run: () => controller.openDialog(workspaceId, typeof displayTitle === 'string' ? displayTitle : '', typeof path === 'string' ? path : ''),
          }];
        },
      }), `${PACKAGE_ID}: workspace context menu`);
    });
  },
};

export default plugin;
