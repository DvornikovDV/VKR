import test from 'node:test';
import assert from 'node:assert/strict';

import { WidgetManager } from '../public/widget-manager.js';
import { FileManager } from '../public/file-manager.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.destroyed = false;
    this.handlers = new Map();
    this._x = attrs.x ?? 0;
    this._y = attrs.y ?? 0;
    this._width = attrs.width ?? 200;
    this._height = attrs.height ?? 150;
    this._scaleX = attrs.scaleX ?? 1;
    this._scaleY = attrs.scaleY ?? 1;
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
      this.parent = null;
    }
    for (const child of [...this.children]) {
      child.destroy();
    }
    this.children = [];
  }

  destroyChildren() {
    for (const child of [...this.children]) {
      child.destroy();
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
    if (!this.handlers.has(eventName)) return;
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

  width() {
    return this._width;
  }

  height() {
    return this._height;
  }

  scaleX() {
    return this._scaleX;
  }

  scaleY() {
    return this._scaleY;
  }

  scale({ x, y } = {}) {
    if (typeof x === 'number') this._scaleX = x;
    if (typeof y === 'number') this._scaleY = y;
  }

  image() {
    return { width: this._width, height: this._height };
  }

  getAttr(key) {
    return this.attrs[key];
  }

  setAttr(key, val) {
    this.attrs[key] = val;
  }

  batchDraw() {}
  draw() {}
}

globalThis.Konva = {
  Group: MockKonvaNode,
  Rect: MockKonvaNode,
  Text: MockKonvaNode,
  Circle: MockKonvaNode,
  Image: MockKonvaNode,
};

globalThis.document = {
  createElement: (tag) => ({
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
    toDataURL: () => 'data:image/png;base64,mockImageData',
  }),
};

globalThis.Image = class MockImage {
  set src(val) {
    setTimeout(() => this.onload?.(), 0);
  }
};

function createImageNode(attrs = {}) {
  const node = new MockKonvaNode({
    imageId: attrs.imageId || 'image-1',
    x: attrs.x ?? 10,
    y: attrs.y ?? 20,
    width: attrs.width ?? 400,
    height: attrs.height ?? 300,
    scaleX: attrs.scaleX ?? 1,
    scaleY: attrs.scaleY ?? 1,
  });
  node._id = attrs.imageId || 'image-1';
  node._cp_points = [];
  return node;
}

function createImageManager(imagesMap) {
  const images = imagesMap || new Map([['image-1', createImageNode()]]);

  return {
    images: Array.from(images.values()),
    getImage(imageId) {
      return images.get(imageId) || null;
    },
    getImages() {
      return Array.from(images.values());
    },
    clear() {
      this.images = [];
    },
    attachSelectionFrame() {},
    attachContextMenu() {},
  };
}

function createMockHarness() {
  const layer = new MockKonvaNode({ id: 'layer' });
  const gridGroup = new MockKonvaNode({ id: 'gridGroup' });
  const imagesGroup = new MockKonvaNode({ id: 'imagesGroup' });
  const connectionsGroup = new MockKonvaNode({ id: 'connectionsGroup' });
  const pointsGroup = new MockKonvaNode({ id: 'pointsGroup' });
  const widgetsGroup = new MockKonvaNode({ id: 'widgetsGroup' });
  const overlayGroup = new MockKonvaNode({ id: 'overlayGroup' });

  layer.add(gridGroup);
  layer.add(imagesGroup);
  layer.add(connectionsGroup);
  layer.add(pointsGroup);
  layer.add(widgetsGroup);
  layer.add(overlayGroup);

  const canvasManager = {
    getLayer: () => layer,
    getGridGroup: () => gridGroup,
    getImagesGroup: () => imagesGroup,
    getConnectionsGroup: () => connectionsGroup,
    getPointsGroup: () => pointsGroup,
    getWidgetsGroup: () => widgetsGroup,
    getOverlayGroup: () => overlayGroup,
    addGrid: () => {},
  };

  const imageManager = createImageManager();
  const connectionPointManager = {
    exportPoints: () => [],
    importPoints: () => {},
    clear: () => {},
  };
  const connectionManager = {
    exportConnections: () => [],
    importConnections: () => {},
    clear: () => {},
  };

  return {
    layer,
    gridGroup,
    imagesGroup,
    connectionsGroup,
    pointsGroup,
    widgetsGroup,
    overlayGroup,
    canvasManager,
    imageManager,
    connectionPointManager,
    connectionManager,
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

test('exportWidgets exports reordered widgets in exact back-to-front Z-order', () => {
  const { layer, widgetsGroup, canvasManager, imageManager } = createMockHarness();
  const widgetManager = new WidgetManager(layer, imageManager, canvasManager);

  // 1. Create 4 widgets: W1, W2, W3, W4
  const w1 = widgetManager.create(createWidgetConfig('number-display', { text: 'W1' }));
  const w2 = widgetManager.create(createWidgetConfig('text-display', { text: 'W2', y: 100 }));
  const w3 = widgetManager.create(createWidgetConfig('label', { text: 'W3', y: 140 }));
  const w4 = widgetManager.create(createWidgetConfig('button', { text: 'W4', y: 180 }));

  assert.deepEqual(
    widgetManager.widgets.map((w) => w.id),
    [w1.id, w2.id, w3.id, w4.id],
    'Initial widgets array must follow creation order'
  );

  // 2. Perform Z-order manipulation:
  // Move W2 to front -> sequence becomes [W1, W3, W4, W2]
  widgetManager.bringToFront(w2.id);
  // Move W4 to back -> sequence becomes [W4, W1, W3, W2]
  widgetManager.sendToBack(w4.id);

  assert.deepEqual(
    widgetManager.widgets.map((w) => w.id),
    [w4.id, w1.id, w3.id, w2.id],
    'WidgetManager.widgets must match reordered stacking sequence'
  );

  // 3. Export widgets
  const exported = widgetManager.exportWidgets();

  // Invariant assertion: Diagram JSON export must NOT introduce extra wrapping.
  // Must be an Array of widget configuration objects.
  assert.ok(Array.isArray(exported), 'exportWidgets must return an Array');
  assert.equal(exported.length, 4, 'Must export all 4 widgets');

  // Verify exact back-to-front ordering in exported array
  assert.deepEqual(
    exported.map((w) => w.id),
    [w4.id, w1.id, w3.id, w2.id],
    'Exported widgets array must preserve exact back-to-front order'
  );

  // Verify visual konvaGroup nodes match exported order
  assert.equal(widgetsGroup.children.length, 4);
  assert.equal(w4.konvaGroup.getZIndex(), 0, 'Backmost widget W4 must have Z-index 0');
  assert.equal(w1.konvaGroup.getZIndex(), 1, 'W1 must have Z-index 1');
  assert.equal(w3.konvaGroup.getZIndex(), 2, 'W3 must have Z-index 2');
  assert.equal(w2.konvaGroup.getZIndex(), 3, 'Frontmost widget W2 must have Z-index 3');
});

test('importWidgets reconstructs identical Z-order and array sequence from exported array', () => {
  const { layer: srcLayer, canvasManager: srcCanvas, imageManager: srcImg } = createMockHarness();
  const srcManager = new WidgetManager(srcLayer, srcImg, srcCanvas);

  const w1 = srcManager.create(createWidgetConfig('number-display'));
  const w2 = srcManager.create(createWidgetConfig('text-display', { y: 100 }));
  const w3 = srcManager.create(createWidgetConfig('label', { y: 140 }));

  // Reorder: bring W1 to front -> [W2, W3, W1]
  srcManager.bringToFront(w1.id);
  const exported = srcManager.exportWidgets();
  assert.deepEqual(exported.map((w) => w.id), [w2.id, w3.id, w1.id]);

  // Import into a fresh runtime
  const { layer: destLayer, widgetsGroup: destGroup, canvasManager: destCanvas, imageManager: destImg } = createMockHarness();
  const destManager = new WidgetManager(destLayer, destImg, destCanvas);

  destManager.importWidgets(exported, destImg);

  // Assert array sequence reconstructed
  assert.deepEqual(
    destManager.widgets.map((w) => w.id),
    [w2.id, w3.id, w1.id],
    'Imported widgets array sequence must be identical to source export sequence'
  );

  // Assert Konva visual stacking reconstructed
  assert.equal(destGroup.children.length, 3, 'All 3 widgets must be attached to widgetsGroup');
  const importedW2 = destManager.getWidget(w2.id);
  const importedW3 = destManager.getWidget(w3.id);
  const importedW1 = destManager.getWidget(w1.id);

  assert.equal(importedW2.konvaGroup.getZIndex(), 0, 'W2 must be at Z-index 0');
  assert.equal(importedW3.konvaGroup.getZIndex(), 1, 'W3 must be at Z-index 1');
  assert.equal(importedW1.konvaGroup.getZIndex(), 2, 'W1 must be at Z-index 2');

  // Verify subsequent Z-order manipulation works on imported widgets
  destManager.bringToFront(w2.id);
  assert.deepEqual(
    destManager.widgets.map((w) => w.id),
    [w3.id, w1.id, w2.id],
    'bringToFront on imported widget must update array and stacking'
  );
  assert.equal(importedW2.konvaGroup.getZIndex(), 2, 'W2 moved to front must have Z-index 2');
});

test('FileManager layout serialization and roundtrip preserves stacking order and container groups', async () => {
  const harness = createMockHarness();
  const widgetManager = new WidgetManager(harness.layer, harness.imageManager, harness.canvasManager);
  const fileManager = new FileManager(
    harness.canvasManager,
    harness.imageManager,
    harness.connectionPointManager,
    harness.connectionManager,
    widgetManager
  );

  const wA = widgetManager.create(createWidgetConfig('number-display', { text: 'A' }));
  const wB = widgetManager.create(createWidgetConfig('button', { text: 'B', y: 100 }));
  const wC = widgetManager.create(createWidgetConfig('slider', { text: 'C', y: 150 }));

  // Reorder: send wB to back -> [wB, wA, wC]
  widgetManager.sendToBack(wB.id);

  // Serialize layout via FileManager
  const layout = await fileManager.serializeLayout();

  // Invariant assertions:
  assert.ok(Array.isArray(layout.widgets), 'layout.widgets must be an Array');
  assert.deepEqual(
    layout.widgets.map((w) => w.id),
    [wB.id, wA.id, wC.id],
    'layout.widgets must be serialized in exact back-to-front order'
  );

  // Apply serialized layout with clearBeforeApply: true
  // This verifies that clearCanvas/applySerializedLayout preserves container group hierarchy
  await fileManager.applySerializedLayout(layout, { clearBeforeApply: true });

  // Verify that widgetsGroup remains attached to base layer and contains the imported widgets
  assert.equal(
    harness.canvasManager.getWidgetsGroup().parent,
    harness.layer,
    'widgetsGroup must remain attached to base layer after clearBeforeApply and import'
  );
  assert.ok(
    harness.layer.children.includes(harness.canvasManager.getWidgetsGroup()),
    'layer.children must continue to include widgetsGroup after roundtrip'
  );

  // Verify that imported background image is retargeted to imagesGroup, not directly to layer
  const importedImage = harness.imageManager.images[0];
  assert.ok(importedImage, 'Imported image must be present in imageManager');
  assert.equal(
    importedImage.parent,
    harness.canvasManager.getImagesGroup(),
    'Imported image must be attached to imagesGroup, not directly to root layer'
  );

  assert.deepEqual(
    widgetManager.widgets.map((w) => w.id),
    [wB.id, wA.id, wC.id],
    'widgetManager.widgets after roundtrip must match serialized order'
  );

  const reloadedWB = widgetManager.getWidget(wB.id);
  const reloadedWA = widgetManager.getWidget(wA.id);
  const reloadedWC = widgetManager.getWidget(wC.id);

  assert.equal(reloadedWB.konvaGroup.getZIndex(), 0, 'wB must be at Z-index 0');
  assert.equal(reloadedWA.konvaGroup.getZIndex(), 1, 'wA must be at Z-index 1');
  assert.equal(reloadedWC.konvaGroup.getZIndex(), 2, 'wC must be at Z-index 2');
});
