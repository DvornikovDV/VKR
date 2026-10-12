import test from 'node:test';
import assert from 'node:assert/strict';

import { WidgetManager } from '../public/widget-manager.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.destroyed = false;
    this.handlers = new Map();
    this._x = attrs.x ?? 0;
    this._y = attrs.y ?? 0;
    this._draggable = Boolean(attrs.draggable);
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  destroy() {
    this.destroyed = true;
    if (this.parent && Array.isArray(this.parent.children)) {
      const idx = this.parent.children.indexOf(this);
      if (idx !== -1) {
        this.parent.children.splice(idx, 1);
      }
    }
    this.children = [];
  }

  getZIndex() {
    if (!this.parent) return 0;
    return this.parent.children.indexOf(this);
  }

  setZIndex(index) {
    if (!this.parent) return this;
    const oldIndex = this.parent.children.indexOf(this);
    if (oldIndex !== -1) {
      this.parent.children.splice(oldIndex, 1);
    }
    const targetIndex = Math.max(0, Math.min(index, this.parent.children.length));
    this.parent.children.splice(targetIndex, 0, this);
    return this;
  }

  moveToTop() {
    if (!this.parent) return this;
    const idx = this.parent.children.indexOf(this);
    if (idx !== -1) {
      this.parent.children.splice(idx, 1);
    }
    this.parent.children.push(this);
    return this;
  }

  moveToBottom() {
    if (!this.parent) return this;
    const idx = this.parent.children.indexOf(this);
    if (idx !== -1) {
      this.parent.children.splice(idx, 1);
    }
    this.parent.children.unshift(this);
    return this;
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

  batchDraw() {}
  draw() {}
}

globalThis.Konva = {
  Group: MockKonvaNode,
  Rect: MockKonvaNode,
  Text: MockKonvaNode,
  Circle: MockKonvaNode,
};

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

function createMockHarness() {
  const layer = new MockKonvaNode({ id: 'layer' });
  const widgetsGroup = new MockKonvaNode({ id: 'widgetsGroup' });
  layer.add(widgetsGroup);

  const canvasManager = {
    getLayer: () => layer,
    getWidgetsGroup: () => widgetsGroup,
  };

  const imageManager = createImageManager();

  return {
    layer,
    widgetsGroup,
    canvasManager,
    imageManager,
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

test('WidgetManager retargets widget rendering to widgetsGroup when canvasManager provides it', () => {
  const { layer, widgetsGroup, canvasManager, imageManager } = createMockHarness();
  const manager = new WidgetManager(layer, imageManager, canvasManager);

  const widget = manager.create(createWidgetConfig('number-display'));
  assert.ok(widget);
  assert.equal(widget.konvaGroup.parent, widgetsGroup, 'Widget konvaGroup must be added to widgetsGroup, not root layer');
  assert.equal(layer.children.length, 1, 'Root layer must contain only widgetsGroup');
  assert.equal(widgetsGroup.children.length, 1, 'widgetsGroup must contain the widget');
});

test('WidgetManager falls back to container/layer when canvasManager does not provide widgetsGroup', () => {
  const layer = new MockKonvaNode({ id: 'plain-layer' });
  const imageManager = createImageManager();
  const manager = new WidgetManager(layer, imageManager, {});

  const widget = manager.create(createWidgetConfig('text-display'));
  assert.ok(widget);
  assert.equal(widget.konvaGroup.parent, layer, 'Widget konvaGroup must fall back to layer container');
});

test('bringToFront moves widget konvaGroup to top of widgetsGroup and synchronizes this.widgets array', () => {
  const { layer, widgetsGroup, canvasManager, imageManager } = createMockHarness();
  const manager = new WidgetManager(layer, imageManager, canvasManager);

  const w1 = manager.create(createWidgetConfig('number-display', { y: 20 }));
  const w2 = manager.create(createWidgetConfig('text-display', { y: 60 }));
  const w3 = manager.create(createWidgetConfig('label', { y: 100 }));

  assert.deepEqual(manager.widgets.map((w) => w.id), [w1.id, w2.id, w3.id]);
  assert.deepEqual(widgetsGroup.children, [w1.konvaGroup, w2.konvaGroup, w3.konvaGroup]);

  let orderChangedPayload = null;
  manager.onWidgetOrderChanged = (widget) => {
    orderChangedPayload = widget;
  };

  const result = manager.bringToFront(w1.id);

  assert.equal(result, true, 'bringToFront must return true on success');
  assert.equal(orderChangedPayload, w1, 'onWidgetOrderChanged must be called with the affected widget');
  assert.deepEqual(
    manager.widgets.map((w) => w.id),
    [w2.id, w3.id, w1.id],
    'this.widgets array must move w1 to the end'
  );
  assert.deepEqual(
    widgetsGroup.children,
    [w2.konvaGroup, w3.konvaGroup, w1.konvaGroup],
    'widgetsGroup.children must place w1.konvaGroup at the end'
  );
  assert.equal(w1.konvaGroup.parent, widgetsGroup, 'w1.konvaGroup must remain within widgetsGroup');
});

test('sendToBack moves widget konvaGroup to bottom of widgetsGroup and synchronizes this.widgets array', () => {
  const { layer, widgetsGroup, canvasManager, imageManager } = createMockHarness();
  const manager = new WidgetManager(layer, imageManager, canvasManager);

  const w1 = manager.create(createWidgetConfig('number-display', { y: 20 }));
  const w2 = manager.create(createWidgetConfig('text-display', { y: 60 }));
  const w3 = manager.create(createWidgetConfig('label', { y: 100 }));

  assert.deepEqual(manager.widgets.map((w) => w.id), [w1.id, w2.id, w3.id]);
  assert.deepEqual(widgetsGroup.children, [w1.konvaGroup, w2.konvaGroup, w3.konvaGroup]);

  let orderChangedPayload = null;
  manager.onWidgetOrderChanged = (widget) => {
    orderChangedPayload = widget;
  };

  const result = manager.sendToBack(w3.id);

  assert.equal(result, true, 'sendToBack must return true on success');
  assert.equal(orderChangedPayload, w3, 'onWidgetOrderChanged must be called with the affected widget');
  assert.deepEqual(
    manager.widgets.map((w) => w.id),
    [w3.id, w1.id, w2.id],
    'this.widgets array must move w3 to index 0'
  );
  assert.deepEqual(
    widgetsGroup.children,
    [w3.konvaGroup, w1.konvaGroup, w2.konvaGroup],
    'widgetsGroup.children must place w3.konvaGroup at index 0'
  );
  assert.equal(w3.konvaGroup.parent, widgetsGroup, 'w3.konvaGroup must remain within widgetsGroup');
});

test('bringToFront and sendToBack with non-existent widget ID return false without throwing or corrupting array', () => {
  const { layer, widgetsGroup, canvasManager, imageManager } = createMockHarness();
  const manager = new WidgetManager(layer, imageManager, canvasManager);

  const w1 = manager.create(createWidgetConfig('number-display', { y: 20 }));
  const w2 = manager.create(createWidgetConfig('text-display', { y: 60 }));

  let callbackCalled = false;
  manager.onWidgetOrderChanged = () => {
    callbackCalled = true;
  };

  const initialWidgetIds = [w1.id, w2.id];
  const initialKonvaChildren = [...widgetsGroup.children];

  // Negative scenario 1: non-existent ID string
  const frontResult = manager.bringToFront('non-existent-id');
  assert.equal(frontResult, false, 'bringToFront with invalid ID must return false');
  assert.deepEqual(manager.widgets.map((w) => w.id), initialWidgetIds);
  assert.deepEqual(widgetsGroup.children, initialKonvaChildren);
  assert.equal(callbackCalled, false, 'Callback must not be called for non-existent ID');

  // Negative scenario 2: sendToBack with non-existent ID string
  const backResult = manager.sendToBack('non-existent-id');
  assert.equal(backResult, false, 'sendToBack with invalid ID must return false');
  assert.deepEqual(manager.widgets.map((w) => w.id), initialWidgetIds);
  assert.deepEqual(widgetsGroup.children, initialKonvaChildren);
  assert.equal(callbackCalled, false, 'Callback must not be called for non-existent ID');

  // Negative scenario 3: null / undefined / empty
  assert.equal(manager.bringToFront(null), false);
  assert.equal(manager.bringToFront(undefined), false);
  assert.equal(manager.sendToBack(null), false);
  assert.equal(manager.sendToBack(undefined), false);
  assert.deepEqual(manager.widgets.map((w) => w.id), initialWidgetIds);
  assert.deepEqual(widgetsGroup.children, initialKonvaChildren);
});
