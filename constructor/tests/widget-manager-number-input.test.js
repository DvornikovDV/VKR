import test from 'node:test';
import assert from 'node:assert/strict';

import { WidgetManager } from '../public/widget-manager.js';
import { createWidget, NumberInputWidget } from '../public/widget-types.js';

// Minimal Konva mock for headless node:test environment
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

  getZIndex() {
    return 0;
  }

  setZIndex() {}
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

test('WidgetManager.exportWidgets exports currentValue for number-input widget', () => {
  const imageManager = createImageManager();
  const manager = new WidgetManager(createLayer(), imageManager, {});

  const widget = manager.create(createWidgetConfig('number-input', {
    min: 0,
    max: 100,
    step: 5,
    currentValue: 25,
  }));

  assert.ok(widget instanceof NumberInputWidget);
  assert.strictEqual(widget.currentValue, 25);

  const exported = manager.exportWidgets();
  assert.strictEqual(exported.length, 1);

  const exportedWidget = exported[0];
  assert.strictEqual(exportedWidget.id, widget.id);
  assert.strictEqual(exportedWidget.type, 'number-input');
  assert.strictEqual(exportedWidget.currentValue, 25, 'exportWidgets must include currentValue: w.currentValue');
  assert.strictEqual(exportedWidget.min, 0);
  assert.strictEqual(exportedWidget.max, 100);
  assert.strictEqual(exportedWidget.step, 5);
});

test('WidgetManager serialization round-trip preserves currentValue across export and import', () => {
  const imageManager = createImageManager();
  const sourceManager = new WidgetManager(createLayer(), imageManager, {});

  const w1 = sourceManager.create(createWidgetConfig('number-input', {
    min: 10,
    max: 50,
    step: 2,
    currentValue: 34,
  }));
  const w2 = sourceManager.create(createWidgetConfig('number-input', {
    y: 120,
    min: -100,
    max: 0,
    step: 10,
    currentValue: -40,
  }));

  const exported = sourceManager.exportWidgets();
  assert.strictEqual(exported.length, 2);

  const targetManager = new WidgetManager(createLayer(), imageManager, {});
  targetManager.importWidgets(exported, imageManager);

  assert.strictEqual(targetManager.widgets.length, 2);

  const importedW1 = targetManager.getWidget(w1.id);
  const importedW2 = targetManager.getWidget(w2.id);

  assert.ok(importedW1, 'w1 must be restored');
  assert.ok(importedW2, 'w2 must be restored');
  assert.strictEqual(importedW1.currentValue, 34, 'currentValue 34 must be preserved across import');
  assert.strictEqual(importedW2.currentValue, -40, 'negative currentValue -40 must be preserved across import');

  // Verify re-export matches
  const reexported = targetManager.exportWidgets();
  const reexportedW1 = reexported.find(w => w.id === w1.id);
  const reexportedW2 = reexported.find(w => w.id === w2.id);

  assert.strictEqual(reexportedW1.currentValue, 34);
  assert.strictEqual(reexportedW2.currentValue, -40);
});

test('WidgetManager.importWidgets falls back to widget.min via _clampValue for legacy diagrams lacking currentValue', () => {
  const imageManager = createImageManager();
  const manager = new WidgetManager(createLayer(), imageManager, {});

  // Legacy diagram payload without currentValue property
  const legacyData = [
    {
      id: 'legacy_widget_1',
      type: 'number-input',
      imageId: 'image-1',
      x: 50,
      y: 50,
      width: 100,
      height: 30,
      min: 15,
      max: 60,
      step: 5,
      // no currentValue
    },
    {
      id: 'legacy_widget_negative_min',
      type: 'number-input',
      imageId: 'image-1',
      x: 50,
      y: 100,
      width: 100,
      height: 30,
      min: -30,
      max: 30,
      step: 5,
      // no currentValue; must NOT default to 0
    },
    {
      id: 'legacy_widget_offset_step',
      type: 'number-input',
      imageId: 'image-1',
      x: 50,
      y: 150,
      width: 100,
      height: 30,
      min: 1,
      max: 10,
      step: 2,
      // no currentValue; valid steps: 1, 3, 5, 7, 9 -> min is 1
    },
  ];

  manager.importWidgets(legacyData, imageManager);

  const w1 = manager.getWidget('legacy_widget_1');
  const w2 = manager.getWidget('legacy_widget_negative_min');
  const w3 = manager.getWidget('legacy_widget_offset_step');

  assert.ok(w1 && w2 && w3, 'all legacy widgets must be imported');
  assert.strictEqual(w1.currentValue, 15, 'missing currentValue must initialize to widget.min (15)');
  assert.strictEqual(w2.currentValue, -30, 'missing currentValue with negative min must initialize to widget.min (-30), not 0');
  assert.strictEqual(w3.currentValue, 1, 'missing currentValue with offset step must initialize to widget.min (1)');

  // Re-exporting legacy widgets upgrades them to include the initialized currentValue
  const exported = manager.exportWidgets();
  const exportedW1 = exported.find(w => w.id === 'legacy_widget_1');
  const exportedW2 = exported.find(w => w.id === 'legacy_widget_negative_min');
  const exportedW3 = exported.find(w => w.id === 'legacy_widget_offset_step');

  assert.strictEqual(exportedW1.currentValue, 15);
  assert.strictEqual(exportedW2.currentValue, -30);
  assert.strictEqual(exportedW3.currentValue, 1);
});

test('WidgetManager.importWidgets safely falls back to widget.min when currentValue is undefined, null, or NaN', () => {
  const imageManager = createImageManager();
  const manager = new WidgetManager(createLayer(), imageManager, {});

  const malformedData = [
    {
      id: 'w_undef',
      type: 'number-input',
      imageId: 'image-1',
      x: 40,
      y: 40,
      min: 20,
      max: 80,
      step: 10,
      currentValue: undefined,
    },
    {
      id: 'w_null',
      type: 'number-input',
      imageId: 'image-1',
      x: 40,
      y: 80,
      min: 5,
      max: 25,
      step: 5,
      currentValue: null,
    },
    {
      id: 'w_nan',
      type: 'number-input',
      imageId: 'image-1',
      x: 40,
      y: 120,
      min: 50,
      max: 100,
      step: 10,
      currentValue: NaN,
    },
  ];

  manager.importWidgets(malformedData, imageManager);

  const wUndef = manager.getWidget('w_undef');
  const wNull = manager.getWidget('w_null');
  const wNaN = manager.getWidget('w_nan');

  assert.strictEqual(wUndef.currentValue, 20, 'undefined currentValue must initialize to min (20)');
  assert.strictEqual(wNull.currentValue, 5, 'null currentValue must fallback to min (5), not null');
  assert.strictEqual(wNaN.currentValue, 50, 'NaN currentValue must fallback to min (50), not NaN');

  // Verify none of the exported values are null or NaN
  const exported = manager.exportWidgets();
  exported.forEach(w => {
    assert.strictEqual(typeof w.currentValue, 'number', 'exported currentValue must always be a number');
    assert.ok(Number.isFinite(w.currentValue), 'exported currentValue must be finite');
  });
});

test('createWidget initializes currentValue to widget.min via _clampValue when currentValue is undefined or omitted', () => {
  // Direct createWidget check verifying legacy compatibility contract
  const wWithoutCurrentValue = createWidget('number-input', {
    id: 'cw_no_val',
    min: -25,
    max: 25,
    step: 5,
  });

  assert.strictEqual(wWithoutCurrentValue.currentValue, -25, 'createWidget must initialize currentValue to widget.min via _clampValue');

  const wWithExplicitUndefined = createWidget('number-input', {
    id: 'cw_undef',
    min: 40,
    max: 120,
    step: 10,
    currentValue: undefined,
  });

  assert.strictEqual(wWithExplicitUndefined.currentValue, 40, 'createWidget must initialize currentValue to widget.min when explicitly undefined');

  const wWithExplicitZero = createWidget('number-input', {
    id: 'cw_zero',
    min: -25,
    max: 25,
    step: 5,
    currentValue: 0,
  });

  assert.strictEqual(wWithExplicitZero.currentValue, 0, 'createWidget must preserve explicit currentValue: 0 within range');
});

test('WidgetManager preserves other widget types and attributes without side-effects', () => {
  const imageManager = createImageManager();
  const manager = new WidgetManager(createLayer(), imageManager, {});

  manager.create(createWidgetConfig('slider', { min: 0, max: 100, step: 1, value: 45 }));
  manager.create(createWidgetConfig('number-display', { decimals: 2, unit: 'bar', displayValue: 12.34 }));
  manager.create(createWidgetConfig('number-input', { min: 0, max: 50, step: 5, currentValue: 15 }));

  const exported = manager.exportWidgets();
  assert.strictEqual(exported.length, 3);

  const slider = exported.find(w => w.type === 'slider');
  const display = exported.find(w => w.type === 'number-display');
  const numInput = exported.find(w => w.type === 'number-input');

  assert.strictEqual(slider.value, 45);
  assert.strictEqual(display.displayValue, 12.34);
  assert.strictEqual(display.unit, 'bar');
  assert.strictEqual(numInput.currentValue, 15);
  assert.strictEqual(numInput.step, 5);
});
