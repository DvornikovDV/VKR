import test from 'node:test';
import assert from 'node:assert/strict';
import { PropertiesPanel } from '../public/properties-panel.js';

class MockInputElement {
    constructor({ tagName = 'input', type = 'text', className = '', attributes = {} } = {}) {
        this.tagName = tagName;
        this.type = type;
        this.className = className;
        this.attributes = { ...attributes, type, class: className };
        this.value = attributes.value || '';
        this.listeners = new Map();
    }

    getAttribute(name) {
        if (name === 'type') return this.type;
        if (name === 'class') return this.className;
        if (name === 'value') return this.value;
        return this.attributes[name] ?? null;
    }

    setAttribute(name, val) {
        this.attributes[name] = String(val);
        if (name === 'type') this.type = String(val);
        if (name === 'class') this.className = String(val);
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

    blur() {
        this.dispatchEvent({ type: 'blur', target: this });
    }
}

class MockContainer {
    constructor() {
        this._innerHTML = '';
        this.innerHTMLSetCount = 0;
        this.elements = [];
    }

    get innerHTML() {
        return this._innerHTML;
    }

    set innerHTML(html) {
        this._innerHTML = html;
        this.innerHTMLSetCount++;
        this.elements = this._parseHtml(html);
    }

    _parseHtml(html) {
        const found = [];
        const inputRegex = /<input\s+([^>]+)>/g;
        let match;
        while ((match = inputRegex.exec(html)) !== null) {
            const attrString = match[1];
            const attrMap = {};
            const attrRegex = /([a-zA-Z0-9_\-]+)(?:="([^"]*)")?/g;
            let aMatch;
            while ((aMatch = attrRegex.exec(attrString)) !== null) {
                attrMap[aMatch[1]] = aMatch[2] !== undefined ? aMatch[2] : '';
            }
            const el = new MockInputElement({
                tagName: 'input',
                type: attrMap.type || 'text',
                className: attrMap.class || '',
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
            if (selector === '.image-prop-input') {
                return el.className.includes('image-prop-input');
            }
            const match = selector.match(/\.image-prop-input\[data-prop="([^"]+)"\]/);
            if (match) {
                return el.className.includes('image-prop-input') && el.getAttribute('data-prop') === match[1];
            }
            return false;
        });
    }
}

function createMockKonvaImage(attrs = {}) {
    let _x = attrs.x ?? 100;
    let _y = attrs.y ?? 200;
    let _width = attrs.width ?? 300;
    let _height = attrs.height ?? 200;
    let _scaleX = attrs.scaleX ?? 1;
    let _scaleY = attrs.scaleY ?? 1;

    return {
        _id: attrs.id || 'img_1',
        _cp_points: attrs.cpPoints || [{}, {}],
        x(val) {
            if (val !== undefined) _x = val;
            return _x;
        },
        y(val) {
            if (val !== undefined) _y = val;
            return _y;
        },
        width(val) {
            if (val !== undefined) _width = val;
            return _width;
        },
        height(val) {
            if (val !== undefined) _height = val;
            return _height;
        },
        scaleX(val) {
            if (val !== undefined) _scaleX = val;
            return _scaleX;
        },
        scaleY(val) {
            if (val !== undefined) _scaleY = val;
            return _scaleY;
        },
    };
}

test('showPropertiesForImage renders editable numeric inputs with min=150 for dimensions', () => {
    const container = new MockContainer();
    const panel = new PropertiesPanel(null, { containerElement: container });
    const img = createMockKonvaImage({ x: 120, y: 180, width: 250, height: 350, scaleX: 1, scaleY: 1 });

    panel.showPropertiesForImage(img);

    const xInput = container.querySelector('.image-prop-input[data-prop="x"]');
    const yInput = container.querySelector('.image-prop-input[data-prop="y"]');
    const widthInput = container.querySelector('.image-prop-input[data-prop="width"]');
    const heightInput = container.querySelector('.image-prop-input[data-prop="height"]');

    assert.ok(xInput, 'X input must exist');
    assert.ok(yInput, 'Y input must exist');
    assert.ok(widthInput, 'Width input must exist');
    assert.ok(heightInput, 'Height input must exist');

    assert.equal(xInput.value, '120');
    assert.equal(yInput.value, '180');
    assert.equal(widthInput.value, '250');
    assert.equal(heightInput.value, '350');

    assert.equal(xInput.type, 'number');
    assert.equal(yInput.type, 'number');
    assert.equal(widthInput.type, 'number');
    assert.equal(heightInput.type, 'number');

    assert.equal(widthInput.getAttribute('min'), '150');
    assert.equal(heightInput.getAttribute('min'), '150');
});

test('attachImagePropertyListeners validates input and dispatches onImagePositionOrSizeChange', () => {
    const container = new MockContainer();
    const panel = new PropertiesPanel(null, { containerElement: container });
    const img = createMockKonvaImage({ x: 100, y: 150, width: 200, height: 200 });

    const dispatched = [];
    panel.onImagePositionOrSizeChange = (targetImg, prop, val) => {
        dispatched.push({ targetImg, prop, val });
    };

    panel.showPropertiesForImage(img);

    const xInput = container.querySelector('.image-prop-input[data-prop="x"]');
    const widthInput = container.querySelector('.image-prop-input[data-prop="width"]');

    // Valid X change
    xInput.value = '220';
    xInput.dispatchEvent({ type: 'change', target: xInput });

    assert.equal(dispatched.length, 1);
    assert.deepEqual(dispatched[0], { targetImg: img, prop: 'x', val: 220 });

    // Dimension below 150 must clamp to 150
    widthInput.value = '80';
    widthInput.dispatchEvent({ type: 'change', target: widthInput });

    assert.equal(dispatched.length, 2);
    assert.deepEqual(dispatched[1], { targetImg: img, prop: 'width', val: 150 });
    assert.equal(widthInput.value, 150);

    // Invalid NaN input must roll back without dispatching callback
    xInput.value = 'not-a-number';
    xInput.dispatchEvent({ type: 'change', target: xInput });

    assert.equal(dispatched.length, 2, 'NaN input must not dispatch');
    assert.equal(xInput.value, 100, 'NaN input must roll back to current image value');
});

test('refreshImageProperties updates existing inputs in place without innerHTML reassignment', () => {
    const container = new MockContainer();
    const panel = new PropertiesPanel(null, { containerElement: container });
    const img = createMockKonvaImage({ x: 100, y: 100, width: 200, height: 200 });

    panel.showPropertiesForImage(img);
    assert.equal(container.innerHTMLSetCount, 1);

    // Image changes position and scale on canvas
    img.x(320);
    img.y(440);
    img.scaleX(1.5);
    img.scaleY(2.0);

    panel.refreshImageProperties(img);

    // innerHTML must NOT be reassigned
    assert.equal(container.innerHTMLSetCount, 1, 'refreshImageProperties must not recreate innerHTML');

    const xInput = container.querySelector('.image-prop-input[data-prop="x"]');
    const yInput = container.querySelector('.image-prop-input[data-prop="y"]');
    const widthInput = container.querySelector('.image-prop-input[data-prop="width"]');
    const heightInput = container.querySelector('.image-prop-input[data-prop="height"]');

    assert.equal(xInput.value, '320');
    assert.equal(yInput.value, '440');
    assert.equal(widthInput.value, '300'); // 200 * 1.5
    assert.equal(heightInput.value, '400'); // 200 * 2.0
});

test('refreshImageProperties preserves input value when input is document.activeElement', () => {
    const container = new MockContainer();
    const panel = new PropertiesPanel(null, { containerElement: container });
    const img = createMockKonvaImage({ x: 100, y: 100, width: 200, height: 200 });

    panel.showPropertiesForImage(img);

    const xInput = container.querySelector('.image-prop-input[data-prop="x"]');
    const yInput = container.querySelector('.image-prop-input[data-prop="y"]');

    // Simulate user actively typing in xInput
    xInput.value = '105';
    globalThis.document = { activeElement: xInput };

    try {
        img.x(999);
        img.y(555);

        panel.refreshImageProperties(img);

        // xInput value must be preserved since it is activeElement
        assert.equal(xInput.value, '105', 'Active input value must not be overwritten');
        // yInput value must still be updated since it is not activeElement
        assert.equal(yInput.value, '555', 'Non-active input value must update');
    } finally {
        delete globalThis.document;
    }
});
