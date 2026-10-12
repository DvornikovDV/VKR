import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NumberInputWidget,
  WIDGET_DEFAULTS,
  createWidget
} from '../public/widget-types.js';

// Minimal mock for Konva
class MockKonvaNode {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.destroyed = false;
  }
  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }
  destroy() {
    this.destroyed = true;
    this.children = [];
  }
  getZIndex() { return 0; }
  setZIndex() {}
}

globalThis.Konva = {
  Group: MockKonvaNode,
  Rect: MockKonvaNode,
  Text: MockKonvaNode
};

test('WIDGET_DEFAULTS["number-input"] contains currentValue: 0 and numeric bounds', () => {
  const defaults = WIDGET_DEFAULTS['number-input'];
  assert.ok(defaults, 'WIDGET_DEFAULTS["number-input"] must exist');
  assert.strictEqual(defaults.currentValue, 0, 'default currentValue must be 0');
  assert.strictEqual(defaults.min, 0);
  assert.strictEqual(defaults.max, 100);
  assert.strictEqual(defaults.step, 1);
});

test('NumberInputWidget._clampValue clamps values to [min, max]', () => {
  const widget = new NumberInputWidget({
    id: 'w1',
    type: 'number-input',
    min: 10,
    max: 50,
    step: 1
  });

  assert.strictEqual(typeof widget._clampValue, 'function', '_clampValue method must exist');
  assert.strictEqual(widget._clampValue(5), 10, 'value below min must clamp to min');
  assert.strictEqual(widget._clampValue(10), 10, 'min boundary value must be preserved');
  assert.strictEqual(widget._clampValue(25), 25, 'in-range value must be preserved');
  assert.strictEqual(widget._clampValue(50), 50, 'max boundary value must be preserved');
  assert.strictEqual(widget._clampValue(80), 50, 'value above max must clamp to max');
});

test('NumberInputWidget._clampValue supports negative ranges', () => {
  const widget = new NumberInputWidget({
    id: 'w2',
    type: 'number-input',
    min: -50,
    max: -10,
    step: 5
  });

  assert.strictEqual(widget._clampValue(-60), -10 ? -50 : -50, 'below negative min clamps to min');
  assert.strictEqual(widget._clampValue(-50), -50);
  assert.strictEqual(widget._clampValue(-30), -30);
  assert.strictEqual(widget._clampValue(0), -10, 'above negative max clamps to max');
});

test('NumberInputWidget._clampValue quantizes values relative to min for integer steps', () => {
  const widget = new NumberInputWidget({
    id: 'w3',
    type: 'number-input',
    min: 10,
    max: 100,
    step: 5
  });

  assert.strictEqual(widget._clampValue(10), 10);
  assert.strictEqual(widget._clampValue(12), 10, '12 rounds down to 10 relative to min');
  assert.strictEqual(widget._clampValue(13), 15, '13 rounds up to 15 relative to min');
  assert.strictEqual(widget._clampValue(17), 15);
  assert.strictEqual(widget._clampValue(18), 20);

  const widgetOffset = new NumberInputWidget({
    id: 'w3b',
    type: 'number-input',
    min: 1,
    max: 10,
    step: 2
  });
  // Valid steps: 1, 3, 5, 7, 9
  assert.strictEqual(widgetOffset._clampValue(2), 3, '2 quantizes to 3 relative to min 1');
  assert.strictEqual(widgetOffset._clampValue(4), 5, '4 quantizes to 5 relative to min 1');
  assert.strictEqual(widgetOffset._clampValue(8), 9, '8 quantizes to 9 relative to min 1');
});

test('NumberInputWidget._clampValue eliminates floating-point drift for decimal steps (step: 0.1)', () => {
  const widget = new NumberInputWidget({
    id: 'w4',
    type: 'number-input',
    min: 0,
    max: 1,
    step: 0.1
  });

  // 0.3 can produce 0.30000000000000004 in raw IEEE-754 arithmetic
  const val = widget._clampValue(0.3);
  assert.strictEqual(val, 0.3, '0.3 must not have floating-point drift');
  assert.strictEqual(widget._clampValue(0.28), 0.3, '0.28 rounds to 0.3');
  assert.strictEqual(widget._clampValue(0.22), 0.2, '0.22 rounds to 0.2');
  assert.strictEqual(widget._clampValue(0.7), 0.7);
  assert.strictEqual(widget._clampValue(0.99), 1.0);
  assert.strictEqual(widget._clampValue(1.5), 1.0, 'clamped to max');
  assert.strictEqual(widget._clampValue(-0.5), 0.0, 'clamped to min');
});

test('NumberInputWidget._clampValue eliminates floating-point drift for decimal steps (step: 0.25)', () => {
  const widget = new NumberInputWidget({
    id: 'w5',
    type: 'number-input',
    min: 0,
    max: 2,
    step: 0.25
  });

  assert.strictEqual(widget._clampValue(0.3), 0.25);
  assert.strictEqual(widget._clampValue(0.4), 0.5);
  assert.strictEqual(widget._clampValue(0.7), 0.75);
  assert.strictEqual(widget._clampValue(1.15), 1.25);
});

test('NumberInputWidget constructor clamps initial currentValue', () => {
  const w1 = new NumberInputWidget({
    id: 'c1',
    type: 'number-input',
    min: 10,
    max: 50,
    step: 5,
    currentValue: 5 // below min
  });
  assert.strictEqual(w1.currentValue, 10, 'initial currentValue below min must clamp to min');

  const w2 = new NumberInputWidget({
    id: 'c2',
    type: 'number-input',
    min: 10,
    max: 50,
    step: 5,
    currentValue: 80 // above max
  });
  assert.strictEqual(w2.currentValue, 50, 'initial currentValue above max must clamp to max');

  const w3 = new NumberInputWidget({
    id: 'c3',
    type: 'number-input',
    min: 10,
    max: 50,
    step: 5,
    currentValue: 17 // unquantized
  });
  assert.strictEqual(w3.currentValue, 15, 'initial currentValue must be quantized');

  const w4 = new NumberInputWidget({
    id: 'c4',
    type: 'number-input',
    min: 10,
    max: 50,
    step: 5
    // missing currentValue defaults to min
  });
  assert.strictEqual(w4.currentValue, 10, 'missing currentValue defaults to clamped min');
});

test('NumberInputWidget.setValue updates currentValue using _clampValue', () => {
  const widget = new NumberInputWidget({
    id: 's1',
    type: 'number-input',
    min: 0,
    max: 10,
    step: 0.5,
    currentValue: 0
  });

  widget.setValue(-5);
  assert.strictEqual(widget.currentValue, 0, 'setValue below min clamps to 0');

  widget.setValue(15);
  assert.strictEqual(widget.currentValue, 10, 'setValue above max clamps to 10');

  widget.setValue(3.2);
  assert.strictEqual(widget.currentValue, 3.0, 'setValue 3.2 quantizes to 3.0');

  widget.setValue(3.3);
  assert.strictEqual(widget.currentValue, 3.5, 'setValue 3.3 quantizes to 3.5');
});

test('NumberInputWidget.validate returns true for valid quantized values and false otherwise', () => {
  const widget = new NumberInputWidget({
    id: 'v1',
    type: 'number-input',
    min: 0,
    max: 10,
    step: 1,
    currentValue: 0
  });

  assert.strictEqual(widget.validate(5), true, 'valid in-range step value returns true');
  assert.strictEqual(widget.validate(0), true, 'min bound returns true');
  assert.strictEqual(widget.validate(10), true, 'max bound returns true');
  assert.strictEqual(widget.validate(-1), false, 'below min returns false');
  assert.strictEqual(widget.validate(11), false, 'above max returns false');
  assert.strictEqual(widget.validate(5.5), false, 'unquantized value returns false');
  assert.strictEqual(widget.validate(NaN), false, 'NaN returns false');
  assert.strictEqual(widget.validate(null), false, 'null returns false');
  assert.strictEqual(widget.validate('abc'), false, 'non-numeric string returns false');
});

test('createWidget instantiates NumberInputWidget with default currentValue', () => {
  const widget = createWidget('number-input', {
    id: 'cw1',
    x: 10,
    y: 10
  });

  assert.ok(widget instanceof NumberInputWidget);
  assert.strictEqual(widget.currentValue, 0);
  assert.strictEqual(widget.min, 0);
  assert.strictEqual(widget.max, 100);
  assert.strictEqual(widget.step, 1);
});

test('NumberInputWidget.validate rejects booleans, non-numeric objects, and empty/whitespace strings', () => {
  const widget = new NumberInputWidget({
    id: 'v2',
    type: 'number-input',
    min: 0,
    max: 10,
    step: 1,
    currentValue: 0
  });

  assert.strictEqual(widget.validate(false), false, 'boolean false must return false');
  assert.strictEqual(widget.validate(true), false, 'boolean true must return false');
  assert.strictEqual(widget.validate([]), false, 'array must return false');
  assert.strictEqual(widget.validate({}), false, 'object must return false');
  assert.strictEqual(widget.validate(''), false, 'empty string must return false');
  assert.strictEqual(widget.validate('   '), false, 'whitespace string must return false');
});

test('NumberInputWidget._clampValue and validate enforce upper valid step when range is not divisible by step', () => {
  // Case 1: min 0, max 10, step 4 -> valid steps: 0, 4, 8 (12 > 10)
  const widget1 = new NumberInputWidget({
    id: 'w_step4',
    type: 'number-input',
    min: 0,
    max: 10,
    step: 4
  });

  assert.strictEqual(widget1._clampValue(0), 0);
  assert.strictEqual(widget1._clampValue(4), 4);
  assert.strictEqual(widget1._clampValue(8), 8);
  assert.strictEqual(widget1._clampValue(9), 8, '9 quantizes to 8');
  assert.strictEqual(widget1._clampValue(10), 8, '10 clamps to highest valid step (8), not max (10)');
  assert.strictEqual(widget1._clampValue(15), 8, 'value exceeding max clamps to highest valid step (8)');
  assert.strictEqual(widget1.validate(8), true, 'valid step 8 passes validate');
  assert.strictEqual(widget1.validate(10), false, 'non-step max bound 10 fails validate');

  // Case 2: min 1, max 10, step 2 -> valid steps: 1, 3, 5, 7, 9
  const widget2 = new NumberInputWidget({
    id: 'w_step2',
    type: 'number-input',
    min: 1,
    max: 10,
    step: 2
  });

  assert.strictEqual(widget2._clampValue(9), 9);
  assert.strictEqual(widget2._clampValue(10), 9, '10 clamps to highest valid step 9');
  assert.strictEqual(widget2._clampValue(12), 9, '12 clamps to highest valid step 9');
  assert.strictEqual(widget2.validate(9), true, 'valid step 9 passes validate');
  assert.strictEqual(widget2.validate(10), false, 'non-step max bound 10 fails validate');
});
