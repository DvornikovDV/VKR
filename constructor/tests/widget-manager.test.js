import test from 'node:test';
import assert from 'node:assert/strict';

import { FileManager } from '../public/file-manager.js';
import { WidgetManager } from '../public/widget-manager.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.handlers = new Map();
    this.destroyed = false;
    this._x = attrs.x ?? 0;
    this._y = attrs.y ?? 0;
    this._draggable = Boolean(attrs.draggable);
  }

  add(child) {
    this.children.push(child);
    return this;
  }

  destroy() {
    this.destroyed = true;
    this.children = [];
  }

  on(eventName, handler) {
    this.handlers.set(eventName, handler);
  }

  off(eventName, handler) {
    if (!this.handlers.has(eventName)) {
      return;
    }

    if (!handler || this.handlers.get(eventName) === handler) {
      this.handlers.delete(eventName);
    }
  }

  draggable(value) {
    if (typeof value === 'boolean') {
      this._draggable = value;
    }

    return this._draggable;
  }

  x(value) {
    if (typeof value === 'number') {
      this._x = value;
      return this;
    }

    return this._x;
  }

  y(value) {
    if (typeof value === 'number') {
      this._y = value;
      return this;
    }

    return this._y;
  }
}

globalThis.Konva = {
  Group: MockKonvaNode,
  Rect: MockKonvaNode,
  Text: MockKonvaNode,
  Circle: MockKonvaNode,
};

function createLayer() {
  return {
    nodes: [],
    add(node) {
      this.nodes.push(node);
    },
    batchDraw() {},
    destroyChildren() {
      this.nodes = [];
    },
  };
}

function createImageNode(attrs = {}) {
  let _x = attrs.x ?? 10;
  let _y = attrs.y ?? 20;
  let _width = attrs.width ?? 400;
  let _height = attrs.height ?? 300;
  let _scaleX = attrs.scaleX ?? 1;
  let _scaleY = attrs.scaleY ?? 1;

  return {
    x: () => _x,
    y: () => _y,
    width: () => _width,
    height: () => _height,
    scaleX: () => _scaleX,
    scaleY: () => _scaleY,
    scale: ({ x, y }) => {
      if (typeof x === 'number') _scaleX = x;
      if (typeof y === 'number') _scaleY = y;
    },
  };
}

function createImageManager(imagesMap) {
  const images = imagesMap || new Map([['image-1', createImageNode()]]);

  return {
    images: [],
    getImage(imageId) {
      return images.get(imageId) || null;
    },
    getImages() {
      return Array.from(images.values());
    },
    clear() {
      this.images = [];
    },
  };
}

function createWidgetConfig(type, overrides = {}) {
  return {
    type,
    imageId: 'image-1',
    x: 40,
    y: 60,
    width: 120,
    height: 32,
    ...overrides,
  };
}

test('WidgetManager continues widget ids after export/import into a fresh runtime', () => {
  const imageManager = createImageManager();
  const sourceManager = new WidgetManager(createLayer(), imageManager, {});

  const firstWidget = sourceManager.create(createWidgetConfig('number-display'));
  const secondWidget = sourceManager.create(createWidgetConfig('text-display', { y: 110 }));

  assert.equal(firstWidget.id, 'widget_number-display_1');
  assert.equal(secondWidget.id, 'widget_text-display_2');

  const importedManager = new WidgetManager(createLayer(), imageManager, {});
  importedManager.importWidgets(sourceManager.exportWidgets(), imageManager);

  const nextWidget = importedManager.create(createWidgetConfig('number-display', { y: 160 }));
  assert.equal(nextWidget.id, 'widget_number-display_3');
});

test('WidgetManager persists label widgets without telemetry bindings', () => {
  const imageManager = createImageManager();
  const manager = new WidgetManager(createLayer(), imageManager, {});

  const label = manager.create(createWidgetConfig('label', {
    text: 'Pump A',
    bindingId: 'pump-1',
    binding: { deviceId: 'pump-1', metric: 'status' },
  }));

  assert.equal(label.id, 'widget_label_1');
  assert.equal(label.isBindable, false);

  const exported = manager.exportWidgets();
  assert.equal(exported.length, 1);
  assert.equal(exported[0].type, 'label');
  assert.equal(exported[0].text, 'Pump A');
  assert.equal(exported[0].bindingId, null);
  assert.equal(exported[0].binding, null);
  assert.equal(exported[0].bindingMetric, null);
  assert.deepEqual(manager.exportBindings(), []);
});

test('WidgetManager persists button commandValue false and numeric presets through layout serialization only', () => {
  const imageManager = createImageManager();
  const sourceManager = new WidgetManager(createLayer(), imageManager, {});

  const falseButton = sourceManager.create(createWidgetConfig('button', {
    text: 'Silence siren',
    commandValue: false,
    bindingId: 'siren',
    bindingMetric: 'actual_state',
    binding: { deviceId: 'siren', metric: 'actual_state' },
  }));
  const numericButton = sourceManager.create(createWidgetConfig('button', {
    y: 110,
    text: 'Valve 50%',
    commandValue: 128,
  }));
  sourceManager.syncWidgetBinding(falseButton, { deviceId: 'siren', metric: 'actual_state' });

  assert.equal(falseButton.commandValue, false);
  assert.equal(numericButton.commandValue, 128);

  const firstExport = sourceManager.exportWidgets();
  const exportedFalseButton = firstExport.find((widget) => widget.id === falseButton.id);
  const exportedNumericButton = firstExport.find((widget) => widget.id === numericButton.id);

  assert.equal(exportedFalseButton.commandValue, false);
  assert.equal(exportedNumericButton.commandValue, 128);

  const widgetBindings = sourceManager.exportBindings();
  assert.deepEqual(widgetBindings, [
    {
      widgetId: falseButton.id,
      deviceId: 'siren',
      metric: 'actual_state',
    },
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(widgetBindings[0], 'commandValue'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(widgetBindings[0], 'commandType'), false);

  const importedManager = new WidgetManager(createLayer(), imageManager, {});
  importedManager.importWidgets(firstExport, imageManager);

  const secondExport = importedManager.exportWidgets();
  const reexportedFalseButton = secondExport.find((widget) => widget.id === falseButton.id);
  const reexportedNumericButton = secondExport.find((widget) => widget.id === numericButton.id);

  assert.equal(reexportedFalseButton.commandValue, false);
  assert.equal(reexportedNumericButton.commandValue, 128);
  assert.deepEqual(importedManager.exportBindings(), widgetBindings);
});

test('FileManager layout load resyncs widget counter from mixed widget ids and ignores malformed ids', async () => {
  const layer = createLayer();
  const imageManager = createImageManager();
  const widgetManager = new WidgetManager(layer, imageManager, {});
  const fileManager = new FileManager(
    {
      getLayer: () => layer,
      addGrid() {},
    },
    imageManager,
    {
      importPoints() {},
      exportPoints() {
        return [];
      },
      clear() {},
    },
    {
      importConnections() {},
      exportConnections() {
        return [];
      },
      clear() {},
    },
    widgetManager,
    null,
    {}
  );

  await fileManager.applySerializedLayout(
    {
      widgets: [
        {
          ...createWidgetConfig('number-display'),
          id: 'widget_number-display_7',
        },
        {
          ...createWidgetConfig('text-display', { y: 120, text: 'Status' }),
          id: 'widget_text-display_12',
        },
        {
          ...createWidgetConfig('button', { y: 180, text: 'Start' }),
          id: 'unexpected-id',
        },
      ],
    },
    { clearBeforeApply: false }
  );

  const nextWidget = widgetManager.create(createWidgetConfig('toggle', { y: 220 }));
  assert.equal(nextWidget.id, 'widget_toggle_13');
});

test('WidgetManager.onImageResize preserves fixed coordinates and mutual spacing upon image expansion', () => {
  const imageNode = createImageNode({ x: 10, y: 20, width: 400, height: 300 });
  const imageManager = createImageManager(new Map([['image-1', imageNode]]));
  const manager = new WidgetManager(createLayer(), imageManager, {});

  const widget1 = manager.create(createWidgetConfig('number-display', { x: 40, y: 60, width: 120, height: 32 }));
  const widget2 = manager.create(createWidgetConfig('text-display', { x: 200, y: 60, width: 120, height: 32 }));

  assert.equal(widget1.x, 40);
  assert.equal(widget2.x, 200);
  const initialDistance = widget2.x - widget1.x;
  assert.equal(initialDistance, 160);

  // Resize image from 400x300 to 800x600 (scale = 2)
  imageNode.scale({ x: 2, y: 2 });
  manager.onImageResize('image-1', 800, 600);

  // Under Alternative A (fixed spacing):
  // Widgets must retain their exact pixel positions and mutual distance!
  assert.equal(widget1.x, 40, 'Widget 1 must remain at x=40 upon image expansion');
  assert.equal(widget1.y, 60, 'Widget 1 must remain at y=60 upon image expansion');
  assert.equal(widget2.x, 200, 'Widget 2 must remain at x=200 upon image expansion');
  assert.equal(widget2.y, 60, 'Widget 2 must remain at y=60 upon image expansion');
  assert.equal(widget2.x - widget1.x, initialDistance, 'Mutual distance between widgets must not expand');
});

test('WidgetManager.onImageResize clamps widgets only when contracting boundaries collide with them', () => {
  const imageNode = createImageNode({ x: 10, y: 20, width: 500, height: 400 });
  const imageManager = createImageManager(new Map([['image-1', imageNode]]));
  const manager = new WidgetManager(createLayer(), imageManager, {});

  // Widget 1 is on the left: x=50, width=100 (occupies [50..150])
  const widget1 = manager.create(createWidgetConfig('number-display', { x: 50, y: 50, width: 100, height: 32 }));
  // Widget 2 is near the right: x=350, width=100 (occupies [350..450])
  const widget2 = manager.create(createWidgetConfig('text-display', { x: 350, y: 50, width: 100, height: 32 }));

  // Contract image width from 500 down to 300 (new right boundary = imgX + 300 = 10 + 300 = 310)
  imageNode.scale({ x: 300 / 500, y: 1 });
  manager.onImageResize('image-1', 300, 400);

  // Widget 1 (ends at 150) is well within 310, so it must NOT move!
  assert.equal(widget1.x, 50, 'Widget 1 on untouched side must remain stationary at x=50');
  // Widget 2 (ends at 450) exceeds 310, so it must be pushed left to 310 - 100 = 210
  assert.equal(widget2.x, 210, 'Widget 2 must be clamped by shrinking right boundary to x=210');
});
