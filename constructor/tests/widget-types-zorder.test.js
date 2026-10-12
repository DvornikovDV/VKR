import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createWidget,
  DisplayWidget,
  InputWidget,
  ControlWidget,
  NumberDisplayWidget,
  TextDisplayWidget,
  LabelWidget,
  LedWidget,
  NumberInputWidget,
  TextInputWidget,
  ToggleWidget,
  ButtonWidget,
  SliderWidget,
} from '../public/widget-types.js';

class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.destroyed = false;
    this.setZIndexCalls = [];
    this._x = attrs.x ?? 0;
    this._y = attrs.y ?? 0;
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  destroy() {
    this.destroyed = true;
    if (this.parent) {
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
    this.setZIndexCalls.push(index);
    if (!this.parent) return this;
    const oldIndex = this.parent.children.indexOf(this);
    if (oldIndex !== -1) {
      this.parent.children.splice(oldIndex, 1);
    }
    const targetIndex = Math.max(0, Math.min(index, this.parent.children.length));
    this.parent.children.splice(targetIndex, 0, this);
    return this;
  }

  x(val) {
    if (typeof val === 'number') {
      this._x = val;
      return this;
    }
    return this._x;
  }

  y(val) {
    if (typeof val === 'number') {
      this._y = val;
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

function createMockContainer() {
  const container = new MockKonvaNode({ id: 'container' });
  return container;
}

test('Initial render sets konvaGroup without calling setZIndex', () => {
  const container = createMockContainer();
  const widget = createWidget('number-display', { id: 'w-init', x: 10, y: 10, width: 100, height: 30 });

  assert.equal(widget.konvaGroup, null);
  widget.render(container);

  assert.ok(widget.konvaGroup);
  assert.equal(widget.konvaGroup.parent, container);
  assert.equal(widget.konvaGroup.setZIndexCalls.length, 0, 'setZIndex must not be called on initial render');
});

test('Re-rendering widget preserves its previous zIndex within container', () => {
  const container = createMockContainer();

  const bottomNode = new MockKonvaNode({ id: 'bottom-node' });
  container.add(bottomNode);

  const widget = createWidget('number-display', { id: 'widget-middle', x: 10, y: 10, width: 100, height: 30 });
  widget.render(container);

  const topNode = new MockKonvaNode({ id: 'top-node' });
  container.add(topNode);

  assert.equal(container.children.length, 3);
  assert.equal(bottomNode.getZIndex(), 0);
  assert.equal(widget.konvaGroup.getZIndex(), 1);
  assert.equal(topNode.getZIndex(), 2);

  // Subsequent render
  widget.render(container);

  assert.equal(widget.konvaGroup.getZIndex(), 1, 'Widget must remain at zIndex 1 after re-render');
  assert.equal(container.children[0].attrs.id, 'bottom-node');
  assert.equal(container.children[1], widget.konvaGroup);
  assert.equal(container.children[2].attrs.id, 'top-node');
  assert.ok(widget.konvaGroup.setZIndexCalls.length > 0, 'setZIndex must be called on subsequent render');
  assert.equal(widget.konvaGroup.setZIndexCalls[0], 1, 'setZIndex must be called with previous zIndex');
});

test('Multiple sequential render calls maintain constant zIndex', () => {
  const container = createMockContainer();

  const nodeA = new MockKonvaNode({ id: 'node-a' });
  container.add(nodeA);

  const widget = createWidget('text-display', { id: 'widget-seq', x: 20, y: 20, width: 120, height: 25 });
  widget.render(container);

  const nodeB = new MockKonvaNode({ id: 'node-b' });
  container.add(nodeB);

  assert.equal(widget.konvaGroup.getZIndex(), 1);

  for (let i = 0; i < 5; i++) {
    widget.render(container);
    assert.equal(widget.konvaGroup.getZIndex(), 1, `zIndex must remain 1 on render cycle ${i}`);
  }

  assert.equal(container.children[0].attrs.id, 'node-a');
  assert.equal(container.children[1], widget.konvaGroup);
  assert.equal(container.children[2].attrs.id, 'node-b');
});

test('All concrete widget types preserve zIndex on re-render', () => {
  const widgetTypes = [
    { type: 'number-display', class: NumberDisplayWidget },
    { type: 'text-display', class: TextDisplayWidget },
    { type: 'label', class: LabelWidget },
    { type: 'led', class: LedWidget },
    { type: 'number-input', class: NumberInputWidget },
    { type: 'text-input', class: TextInputWidget },
    { type: 'toggle', class: ToggleWidget },
    { type: 'button', class: ButtonWidget },
    { type: 'slider', class: SliderWidget },
  ];

  for (const item of widgetTypes) {
    const container = createMockContainer();
    const bottom = new MockKonvaNode({ id: `bottom-${item.type}` });
    container.add(bottom);

    const widget = createWidget(item.type, { id: `w-${item.type}`, x: 10, y: 10, width: 100, height: 30 });
    assert.ok(widget instanceof item.class);
    widget.render(container);

    const top = new MockKonvaNode({ id: `top-${item.type}` });
    container.add(top);

    assert.equal(widget.konvaGroup.getZIndex(), 1, `${item.type} initial middle index must be 1`);

    // Re-render
    widget.render(container);

    assert.equal(
      widget.konvaGroup.getZIndex(),
      1,
      `${item.type} must retain zIndex 1 after re-render instead of jumping to end`
    );
    assert.equal(container.children[0].attrs.id, `bottom-${item.type}`);
    assert.equal(container.children[1], widget.konvaGroup);
    assert.equal(container.children[2].attrs.id, `top-${item.type}`);
    assert.ok(
      widget.konvaGroup.setZIndexCalls.includes(1),
      `${item.type} must call setZIndex(1) upon re-render`
    );
  }
});
