import test from 'node:test';
import assert from 'node:assert/strict';

import { CanvasManager } from '../public/canvas-manager.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.destroyed = false;
    this._listening = attrs.listening !== false;
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  destroy() {
    this.destroyed = true;
    for (const child of this.children) {
      child.destroy();
    }
    this.children = [];
  }

  off() {}
  on() {}
  draw() {}
  batchDraw() {}

  destroyChildren() {
    for (const child of this.children) {
      child.destroy();
    }
    this.children = [];
  }

  width() {
    return this.attrs.width || 800;
  }

  height() {
    return this.attrs.height || 600;
  }

  scaleX() {
    return 1;
  }

  scaleY() {
    return 1;
  }

  scale() {}
  position() {}
  draggable() {}
}

class MockKonvaStage extends MockKonvaNode {}
class MockKonvaLayer extends MockKonvaNode {}
class MockKonvaGroup extends MockKonvaNode {}
class MockKonvaLine extends MockKonvaNode {}

function setupMockEnvironment() {
  globalThis.Konva = {
    Stage: MockKonvaStage,
    Layer: MockKonvaLayer,
    Group: MockKonvaGroup,
    Line: MockKonvaLine,
  };

  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
  };

  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const containerElement = {
    offsetWidth: 800,
    offsetHeight: 600,
    nodeType: 1,
  };

  const canvasElement = {
    nodeType: 1,
  };

  return { containerElement, canvasElement };
}

test('CanvasManager initializes container groups in strict sequence inside a single layer', () => {
  const { containerElement, canvasElement } = setupMockEnvironment();

  const manager = new CanvasManager({
    canvasContainerElement: containerElement,
    canvasElement: canvasElement,
    disableDocumentFallback: true,
  });

  manager.createStage();

  const stage = manager.getStage();
  assert.ok(stage, 'Stage should be created');
  assert.equal(stage.children.length, 1, 'Stage should contain exactly one physical Konva.Layer');

  const layer = manager.getLayer();
  assert.ok(layer, 'Layer should be created');
  assert.equal(stage.children[0], layer, 'Stage child should be the single base layer');

  // Verify 6 groups in exact sequence:
  // gridGroup (0) -> imagesGroup (1) -> connectionsGroup (2) -> pointsGroup (3) -> widgetsGroup (4) -> overlayGroup (5)
  assert.equal(layer.children.length, 6, 'Layer should contain exactly 6 child groups');
  assert.equal(layer.children[0], manager.getGridGroup(), 'Index 0 must be gridGroup');
  assert.equal(layer.children[1], manager.getImagesGroup(), 'Index 1 must be imagesGroup');
  assert.equal(layer.children[2], manager.getConnectionsGroup(), 'Index 2 must be connectionsGroup');
  assert.equal(layer.children[3], manager.getPointsGroup(), 'Index 3 must be pointsGroup');
  assert.equal(layer.children[4], manager.getWidgetsGroup(), 'Index 4 must be widgetsGroup');
  assert.equal(layer.children[5], manager.getOverlayGroup(), 'Index 5 must be overlayGroup');

  // Verify getters return the group instances
  assert.ok(manager.getImagesGroup() instanceof MockKonvaGroup);
  assert.ok(manager.getConnectionsGroup() instanceof MockKonvaGroup);
  assert.ok(manager.getPointsGroup() instanceof MockKonvaGroup);
  assert.ok(manager.getWidgetsGroup() instanceof MockKonvaGroup);
  assert.ok(manager.getOverlayGroup() instanceof MockKonvaGroup);

  manager.destroy();
});

test('CanvasManager.destroy explicitly nullifies all container group references', () => {
  const { containerElement, canvasElement } = setupMockEnvironment();

  const manager = new CanvasManager({
    canvasContainerElement: containerElement,
    canvasElement: canvasElement,
    disableDocumentFallback: true,
  });

  manager.createStage();

  assert.ok(manager.imagesGroup);
  assert.ok(manager.connectionsGroup);
  assert.ok(manager.pointsGroup);
  assert.ok(manager.widgetsGroup);
  assert.ok(manager.overlayGroup);
  assert.ok(manager.gridGroup);
  assert.ok(manager.layer);
  assert.ok(manager.stage);

  manager.destroy();

  assert.equal(manager.stage, null, 'stage must be null after destroy');
  assert.equal(manager.layer, null, 'layer must be null after destroy');
  assert.equal(manager.gridGroup, null, 'gridGroup must be null after destroy');
  assert.equal(manager.imagesGroup, null, 'imagesGroup must be null after destroy');
  assert.equal(manager.connectionsGroup, null, 'connectionsGroup must be null after destroy');
  assert.equal(manager.pointsGroup, null, 'pointsGroup must be null after destroy');
  assert.equal(manager.widgetsGroup, null, 'widgetsGroup must be null after destroy');
  assert.equal(manager.overlayGroup, null, 'overlayGroup must be null after destroy');
});
