import test from 'node:test';
import assert from 'node:assert/strict';

import { ImageManager } from '../public/image-manager.js';
import { ConnectionManager } from '../public/connection-manager.js';
import { ConnectionEditor } from '../public/connection-editor.js';
import { ConnectionPointManager } from '../public/connection-point-manager.js';
import { SelectionManager } from '../public/selection-manager.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this._position = { x: attrs.x || 0, y: attrs.y || 0 };
    this._points = attrs.points || [];
    this._scale = { x: attrs.scaleX || 1, y: attrs.scaleY || 1 };
    this._width = attrs.width || 200;
    this._height = attrs.height || 150;
    this._visible = true;
    this._eventListeners = new Map();
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  setAttr(key, val) {
    this.attrs[key] = val;
  }

  getAttr(key) {
    return this.attrs[key];
  }

  on(event, handler) {
    this._eventListeners.set(event, handler);
  }

  off(event) {
    if (event) {
      this._eventListeners.delete(event);
    } else {
      this._eventListeners.clear();
    }
  }

  trigger(event, evtObj = {}) {
    const handler = this._eventListeners.get(event);
    if (handler) {
      handler({ cancelBubble: false, evt: { clientX: 100, clientY: 100, preventDefault: () => {}, stopPropagation: () => {}, ...evtObj } });
    }
  }

  x(val) {
    if (typeof val === 'number') {
      this._position.x = val;
      return this;
    }
    return this._position.x;
  }

  y(val) {
    if (typeof val === 'number') {
      this._position.y = val;
      return this;
    }
    return this._position.y;
  }

  position(pos) {
    if (pos) {
      this._position.x = pos.x;
      this._position.y = pos.y;
      return this;
    }
    return { ...this._position };
  }

  width() {
    return this._width;
  }

  height() {
    return this._height;
  }

  scaleX() {
    return this._scale.x;
  }

  scaleY() {
    return this._scale.y;
  }

  scale(s) {
    if (s) {
      this._scale.x = s.x;
      this._scale.y = s.y;
      return this;
    }
    return { ...this._scale };
  }

  size() {
    return { width: this._width, height: this._height };
  }

  points(pts) {
    if (pts) {
      this._points = pts;
      return this;
    }
    return this._points;
  }

  visible(val) {
    if (typeof val === 'boolean') {
      this._visible = val;
      return this;
    }
    return this._visible;
  }

  stopDrag() {}
  fill() {}
  fillEnabled() {}
  hitStrokeWidth() {}
  destroy() {
    this.destroyed = true;
    if (this.parent && Array.isArray(this.parent.children)) {
      const idx = this.parent.children.indexOf(this);
      if (idx !== -1) {
        this.parent.children.splice(idx, 1);
      }
    }
  }

  moveToTop() {}
  draw() {}
  batchDraw() {}
}

class MockKonvaImage extends MockKonvaNode {}
class MockKonvaLine extends MockKonvaNode {}
class MockKonvaCircle extends MockKonvaNode {}
class MockKonvaRect extends MockKonvaNode {}
class MockKonvaGroup extends MockKonvaNode {}
class MockKonvaLayer extends MockKonvaNode {}
class MockKonvaStage extends MockKonvaNode {}

function createMockHarness() {
  const layer = new MockKonvaLayer();
  const imagesGroup = new MockKonvaGroup({ name: 'imagesGroup' });
  const connectionsGroup = new MockKonvaGroup({ name: 'connectionsGroup' });
  const pointsGroup = new MockKonvaGroup({ name: 'pointsGroup' });
  const widgetsGroup = new MockKonvaGroup({ name: 'widgetsGroup' });
  const overlayGroup = new MockKonvaGroup({ name: 'overlayGroup' });

  layer.add(imagesGroup);
  layer.add(connectionsGroup);
  layer.add(pointsGroup);
  layer.add(widgetsGroup);
  layer.add(overlayGroup);

  const stage = new MockKonvaStage();
  stage.add(layer);
  stage.getPointerPosition = () => ({ x: 100, y: 100 });

  let moveToTopCalls = 0;
  layer.moveToTop = (node) => {
    moveToTopCalls++;
  };

  const canvasManager = {
    getStage: () => stage,
    getLayer: () => layer,
    getImagesGroup: () => imagesGroup,
    getConnectionsGroup: () => connectionsGroup,
    getPointsGroup: () => pointsGroup,
    getWidgetsGroup: () => widgetsGroup,
    getOverlayGroup: () => overlayGroup,
  };

  globalThis.Konva = {
    Image: MockKonvaImage,
    Line: MockKonvaLine,
    Circle: MockKonvaCircle,
    Rect: MockKonvaRect,
    Group: MockKonvaGroup,
    Layer: MockKonvaLayer,
    Stage: MockKonvaStage,
  };

  globalThis.Image = class {
    constructor() {
      this.width = 400;
      this.height = 300;
      setTimeout(() => {
        if (typeof this.onload === 'function') {
          this.onload();
        }
      }, 0);
    }
  };

  return {
    canvasManager,
    layer,
    imagesGroup,
    connectionsGroup,
    pointsGroup,
    widgetsGroup,
    overlayGroup,
    getMoveToTopCalls: () => moveToTopCalls,
  };
}

test('T006: ImageManager targets imagesGroup for konvaImg and overlayGroup for selection frame and handle', async () => {
  const { canvasManager, imagesGroup, overlayGroup, layer } = createMockHarness();
  const imageManager = new ImageManager(canvasManager);

  await new Promise((resolve) => {
    imageManager.addImageFromBase64('data:image/png;base64,mock');
    setTimeout(resolve, 10);
  });

  const images = imageManager.getImages();
  assert.equal(images.length, 1);
  const konvaImg = images[0];

  assert.equal(konvaImg.parent, imagesGroup, 'konvaImg must be added to imagesGroup, NOT layer root');
  assert.equal(konvaImg._frame.parent, overlayGroup, 'Selection frame must be added to overlayGroup, NOT layer root');
  assert.equal(konvaImg._handle.parent, overlayGroup, 'Scale handle must be added to overlayGroup, NOT layer root');
});

test('T007: ConnectionManager targets connectionsGroup for created and imported lines', () => {
  const { canvasManager, connectionsGroup } = createMockHarness();
  const connectionManager = new ConnectionManager(canvasManager);

  const pin1 = new MockKonvaCircle({ x: 50, y: 50 });
  pin1.setAttr('cp-meta', { id: 'p1', side: 'right', offset: 0.5 });
  const pin2 = new MockKonvaCircle({ x: 250, y: 150 });
  pin2.setAttr('cp-meta', { id: 'p2', side: 'left', offset: 0.5 });

  const conn = connectionManager.createConnection(pin1, pin2);
  assert.equal(conn.parent, connectionsGroup, 'Created connection must be added to connectionsGroup, NOT layer root');

  const mockCPManager = {
    getPoints: () => [pin1, pin2],
  };

  connectionManager.importConnections(
    [{ id: 'conn_imp_1', fromPinId: 'p1', toPinId: 'p2', segments: [], userModified: false }],
    mockCPManager
  );

  const conns = connectionManager.getConnections();
  assert.equal(conns.length, 1);
  assert.equal(conns[0].parent, connectionsGroup, 'Imported connection must be added to connectionsGroup, NOT layer root');
});

test('T008: ConnectionEditor targets overlayGroup for segment edit handles', () => {
  const { canvasManager, overlayGroup } = createMockHarness();
  const connectionManager = new ConnectionManager(canvasManager);
  const editor = new ConnectionEditor(canvasManager, connectionManager);

  const pin1 = new MockKonvaCircle({ x: 50, y: 50 });
  pin1.setAttr('cp-meta', { id: 'p1' });
  const pin2 = new MockKonvaCircle({ x: 250, y: 150 });
  pin2.setAttr('cp-meta', { id: 'p2' });

  const conn = new MockKonvaLine({ points: [50, 50, 150, 50, 150, 150, 250, 150] });
  conn.setAttr('connection-meta', {
    id: 'conn_1',
    fromPin: pin1,
    toPin: pin2,
    segments: [
      { start: { x: 50, y: 50 }, end: { x: 150, y: 50 }, direction: 'H' },
      { start: { x: 150, y: 50 }, end: { x: 150, y: 150 }, direction: 'V' },
      { start: { x: 150, y: 150 }, end: { x: 250, y: 150 }, direction: 'H' },
    ],
    handles: [],
  });

  editor.addLineEditHandles(conn);
  const meta = conn.getAttr('connection-meta');
  assert.ok(meta.handles.length > 0, 'Handles should be generated');
  for (const handle of meta.handles) {
    assert.equal(handle.parent, overlayGroup, 'Segment handle must be added to overlayGroup, NOT layer root');
  }
});

test('T009: ConnectionPointManager targets pointsGroup for created and imported points', () => {
  const { canvasManager, pointsGroup } = createMockHarness();
  const cpManager = new ConnectionPointManager(canvasManager);

  const imageNode = new MockKonvaImage({ x: 100, y: 100, width: 300, height: 200 });
  imageNode._id = 'img_1';

  const point = cpManager.createConnectionPointOnSide(imageNode, 'top', 0.5);
  assert.equal(point.parent, pointsGroup, 'Created connection point must be added to pointsGroup, NOT layer root');

  const mockImageManager = {
    getImage: (id) => (id === 'img_1' ? imageNode : null),
  };

  cpManager.importPoints(
    [{ id: 'cp_imp_1', side: 'bottom', offset: 0.3, imageId: 'img_1' }],
    mockImageManager
  );

  const importedPoint = cpManager.getPoints()[0];
  assert.equal(importedPoint.parent, pointsGroup, 'Imported connection point must be added to pointsGroup, NOT layer root');
});

test('T010: SelectionManager targets overlayGroup and avoids calling layer.moveToTop on selected elements', () => {
  const { canvasManager, overlayGroup, getMoveToTopCalls } = createMockHarness();
  const selectionManager = new SelectionManager(canvasManager);

  const imageNode = new MockKonvaImage({ x: 50, y: 50, width: 200, height: 150 });
  const frame = new MockKonvaRect();
  const handle = new MockKonvaCircle();

  selectionManager.selectElement(imageNode, frame, handle);
  let selected = selectionManager.getSelected();
  assert.ok(selected, 'Selection should be set');
  assert.equal(getMoveToTopCalls(), 0, 'selectElement must NOT call layer.moveToTop(node)');

  selectionManager.clearSelection();

  const widgetGroup = new MockKonvaGroup({ x: 100, y: 100, width: 80, height: 40 });
  selectionManager.selectWidget({ id: 'w1', konvaGroup: widgetGroup });
  selected = selectionManager.getSelected();
  assert.ok(selected, 'Widget selection should be set');
  assert.equal(selected.highlight.parent, overlayGroup, 'Widget highlight must be added to overlayGroup, NOT layer root');
  assert.equal(getMoveToTopCalls(), 0, 'selectWidget must NOT call layer.moveToTop(group)');

  selectionManager.clearSelection();

  const connLine = new MockKonvaLine({ points: [0, 0, 100, 100] });
  connLine.setAttr('connection-meta', { id: 'c1' });
  selectionManager.selectConnection(connLine);
  selected = selectionManager.getSelected();
  const connMeta = connLine.getAttr('connection-meta');
  assert.ok(connMeta.highlightLine, 'Highlight line should be set');
  assert.equal(connMeta.highlightLine.parent, overlayGroup, 'Connection highlightLine must be added to overlayGroup, NOT layer root');
  assert.equal(getMoveToTopCalls(), 0, 'selectConnection must NOT call layer.moveToTop(connection)');
});
