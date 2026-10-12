import test from 'node:test';
import assert from 'node:assert/strict';
import { PropertiesPanel } from '../public/properties-panel.js';
import { NumberInputWidget } from '../public/widget-types.js';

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
    batchDraw() {}
}

globalThis.Konva = {
    Group: MockKonvaNode,
    Rect: MockKonvaNode,
    Text: MockKonvaNode
};

class MockElement {
    constructor({ tagName = 'input', type = 'text', className = '', id = '', attributes = {} } = {}) {
        this.tagName = tagName;
        this.type = type;
        this.className = className;
        this.id = id;
        this.attributes = { ...attributes };
        if (type) this.attributes.type = type;
        if (className) this.attributes.class = className;
        if (id) this.attributes.id = id;
        this._value = attributes.value !== undefined ? String(attributes.value) : '';
        this.listeners = new Map();
    }

    get value() {
        return this._value;
    }

    set value(val) {
        this._value = val !== null && val !== undefined ? String(val) : '';
        this.attributes.value = this._value;
    }

    getAttribute(name) {
        if (name === 'type') return this.type;
        if (name === 'class') return this.className;
        if (name === 'id') return this.id;
        if (name === 'value') return this.value;
        return this.attributes[name] ?? null;
    }

    setAttribute(name, val) {
        this.attributes[name] = String(val);
        if (name === 'type') this.type = String(val);
        if (name === 'class') this.className = String(val);
        if (name === 'id') this.id = String(val);
        if (name === 'value') this.value = String(val);
    }

    addEventListener(eventName, handler) {
        if (!this.listeners.has(eventName)) {
            this.listeners.set(eventName, []);
        }
        this.listeners.get(eventName).push(handler);
    }

    dispatchEvent(event) {
        const handlers = this.listeners.get(event.type) || [];
        for (const handler of handlers) {
            handler(event);
        }
    }
}

class MockContainer {
    constructor() {
        this._innerHTML = '';
        this.elements = [];
    }

    get innerHTML() {
        return this._innerHTML;
    }

    set innerHTML(html) {
        this._innerHTML = html;
        this.elements = this._parseHtml(html);
    }

    _parseHtml(html) {
        const found = [];
        const tagRegex = /<(input|select)\s+([^>]+)>/g;
        let match;
        while ((match = tagRegex.exec(html)) !== null) {
            const tagName = match[1];
            const attrString = match[2];
            const attrMap = {};
            const attrRegex = /([a-zA-Z0-9_\-]+)(?:="([^"]*)")?/g;
            let aMatch;
            while ((aMatch = attrRegex.exec(attrString)) !== null) {
                attrMap[aMatch[1]] = aMatch[2] !== undefined ? aMatch[2] : '';
            }
            const el = new MockElement({
                tagName,
                type: attrMap.type || (tagName === 'select' ? 'select' : 'text'),
                className: attrMap.class || '',
                id: attrMap.id || '',
                attributes: attrMap,
            });
            el.value = attrMap.value || '';
            found.push(el);
        }
        return found;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
        return this.elements.filter((el) => {
            if (selector.startsWith('#')) {
                return el.id === selector.slice(1);
            }
            if (selector === '.widget-prop-input') {
                return el.className.includes('widget-prop-input');
            }
            const dataPropMatch = selector.match(/\.widget-prop-input\[data-prop="([^"]+)"\]/);
            if (dataPropMatch) {
                return el.className.includes('widget-prop-input') && el.getAttribute('data-prop') === dataPropMatch[1];
            }
            return false;
        });
    }
}

function createSetup(widgetAttrs = {}) {
    const container = new MockContainer();
    const mockLayer = new MockKonvaNode();
    const canvasManager = {
        getLayer: () => mockLayer,
    };
    const panel = new PropertiesPanel(canvasManager, { containerElement: container });
    const widget = new NumberInputWidget({
        id: 'num-1',
        type: 'number-input',
        x: 10,
        y: 20,
        width: 120,
        height: 40,
        min: 0,
        max: 100,
        step: 5,
        currentValue: 15,
        ...widgetAttrs,
    });
    return { container, panel, widget };
}

test('showPropertiesForWidget renders min, max, step, and currentValue inputs for number-input (T008)', () => {
    const { container, panel, widget } = createSetup();
    panel.showPropertiesForWidget(widget);

    const minInput = container.querySelector('.widget-prop-input[data-prop="min"]');
    const maxInput = container.querySelector('.widget-prop-input[data-prop="max"]');
    const stepInput = container.querySelector('.widget-prop-input[data-prop="step"]');
    const currentValueInput = container.querySelector('.widget-prop-input[data-prop="currentValue"]');

    assert.ok(minInput, 'min input must exist');
    assert.ok(maxInput, 'max input must exist');
    assert.ok(stepInput, 'step input must exist');
    assert.ok(currentValueInput, 'currentValue input must exist');

    assert.equal(minInput.value, '0');
    assert.equal(maxInput.value, '100');
    assert.equal(stepInput.value, '5');
    assert.equal(currentValueInput.value, '15');

    assert.match(container.innerHTML, /Параметры ввода/);
    assert.match(container.innerHTML, /Текущее значение/);
});

test('editing currentValue input clamps to [min, max] and quantizes to step with fallback on invalid input (T008)', () => {
    const { container, panel, widget } = createSetup({ min: 0, max: 100, step: 5, currentValue: 10 });
    panel.showPropertiesForWidget(widget);

    const currentValueInput = container.querySelector('.widget-prop-input[data-prop="currentValue"]');
    assert.ok(currentValueInput, 'currentValue input must exist');

    // Valid update quantized to step
    currentValueInput.value = '35';
    currentValueInput.dispatchEvent({ type: 'change', target: currentValueInput });
    assert.equal(widget.currentValue, 35);
    assert.equal(currentValueInput.value, '35');

    // Out-of-bounds update clamps to max
    currentValueInput.value = '150';
    currentValueInput.dispatchEvent({ type: 'change', target: currentValueInput });
    assert.equal(widget.currentValue, 100);
    assert.equal(currentValueInput.value, '100');

    // Invalid non-numeric input rolls back
    currentValueInput.value = 'invalid';
    currentValueInput.dispatchEvent({ type: 'change', target: currentValueInput });
    assert.equal(widget.currentValue, 100);
    assert.equal(currentValueInput.value, '100');
});

test('increasing min >= max auto-adjusts max = min + step and re-clamps currentValue in widget and DOM (T009)', () => {
    const { container, panel, widget } = createSetup({ min: 0, max: 50, step: 5, currentValue: 25 });
    panel.showPropertiesForWidget(widget);

    const minInput = container.querySelector('.widget-prop-input[data-prop="min"]');
    const maxInput = container.querySelector('.widget-prop-input[data-prop="max"]');
    const currentValueInput = container.querySelector('.widget-prop-input[data-prop="currentValue"]');
    assert.ok(currentValueInput, 'currentValue input must exist');

    // Increase min above current max
    minInput.value = '60';
    minInput.dispatchEvent({ type: 'change', target: minInput });

    assert.equal(widget.min, 60);
    assert.equal(widget.max, 65, 'max must auto-adjust to min + step');
    assert.equal(maxInput.value, '65', 'max DOM input value must sync with auto-adjusted max');
    assert.equal(widget.currentValue, 60, 'currentValue must re-clamp to new bounds');
    assert.equal(currentValueInput.value, '60', 'currentValue DOM input value must sync');
});

test('decreasing max <= min auto-adjusts min = max - step and re-clamps currentValue in widget and DOM (T009)', () => {
    const { container, panel, widget } = createSetup({ min: 20, max: 80, step: 2, currentValue: 50 });
    panel.showPropertiesForWidget(widget);

    const minInput = container.querySelector('.widget-prop-input[data-prop="min"]');
    const maxInput = container.querySelector('.widget-prop-input[data-prop="max"]');
    const currentValueInput = container.querySelector('.widget-prop-input[data-prop="currentValue"]');
    assert.ok(currentValueInput, 'currentValue input must exist');

    // Decrease max below current min
    maxInput.value = '10';
    maxInput.dispatchEvent({ type: 'change', target: maxInput });

    assert.equal(widget.max, 10);
    assert.equal(widget.min, 8, 'min must auto-adjust to max - step');
    assert.equal(minInput.value, '8', 'min DOM input value must sync with auto-adjusted min');
    assert.equal(widget.currentValue, 10, 'currentValue must re-clamp to new bounds');
    assert.equal(currentValueInput.value, '10', 'currentValue DOM input value must sync');
});

test('changing step re-clamps currentValue to nearest valid quantized step in widget and DOM (T009)', () => {
    const { container, panel, widget } = createSetup({ min: 0, max: 100, step: 1, currentValue: 17 });
    panel.showPropertiesForWidget(widget);

    const stepInput = container.querySelector('.widget-prop-input[data-prop="step"]');
    const currentValueInput = container.querySelector('.widget-prop-input[data-prop="currentValue"]');
    assert.ok(currentValueInput, 'currentValue input must exist');

    stepInput.value = '5';
    stepInput.dispatchEvent({ type: 'change', target: stepInput });

    assert.equal(widget.step, 5);
    assert.equal(widget.currentValue, 15, 'currentValue must re-clamp to nearest valid step multiple');
    assert.equal(currentValueInput.value, '15', 'currentValue DOM input value must sync');
});

test('getAllowedCommandTypes returns ["set_number"] for number-input (T010)', () => {
    const { panel } = createSetup();

    assert.deepEqual(panel.getAllowedCommandTypes('number-input'), ['set_number']);
    assert.equal(panel.getAllowedCommandType('number-input'), 'set_number');
    assert.equal(panel.isCommandTypeAllowedForWidget('number-input', 'set_number'), true);
    assert.equal(panel.isCommandTypeAllowedForWidget('number-input', 'set_bool'), false);
});
