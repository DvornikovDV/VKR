import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageManager } from '../public/image-manager.js';

class MockKonvaNode {
    constructor(attrs = {}) {
        this.attrs = { ...attrs };
        this._x = attrs.x ?? 0;
        this._y = attrs.y ?? 0;
        this._width = attrs.width ?? 0;
        this._height = attrs.height ?? 0;
        this._scaleX = attrs.scaleX ?? 1;
        this._scaleY = attrs.scaleY ?? 1;
        this.handlers = new Map();
        this.destroyed = false;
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

    width(val) {
        if (typeof val === 'number') {
            this._width = val;
            return this;
        }
        return this._width;
    }

    height(val) {
        if (typeof val === 'number') {
            this._height = val;
            return this;
        }
        return this._height;
    }

    scaleX() {
        return this._scaleX;
    }

    scaleY() {
        return this._scaleY;
    }

    scale(s) {
        if (s) {
            if (typeof s.x === 'number') this._scaleX = s.x;
            if (typeof s.y === 'number') this._scaleY = s.y;
            return this;
        }
        return { x: this._scaleX, y: this._scaleY };
    }

    position(pos) {
        if (pos) {
            if (typeof pos.x === 'number') this._x = pos.x;
            if (typeof pos.y === 'number') this._y = pos.y;
            return this;
        }
        return { x: this._x, y: this._y };
    }

    size(s) {
        if (s) {
            if (typeof s.width === 'number') this._width = s.width;
            if (typeof s.height === 'number') this._height = s.height;
            return this;
        }
        return { width: this._width, height: this._height };
    }

    getAttr(key) {
        return this.attrs[key];
    }

    setAttr(key, val) {
        this.attrs[key] = val;
    }

    destroy() {
        this.destroyed = true;
    }

    on(event, handler) {
        this.handlers.set(event, handler);
    }
}

globalThis.Konva = {
    Rect: MockKonvaNode,
    Circle: MockKonvaNode,
    Image: MockKonvaNode,
};

function createMockImageManager() {
    let batchDrawCalls = 0;
    const mockCanvasManager = {
        getLayer: () => ({
            batchDraw: () => {
                batchDrawCalls++;
            },
            draw: () => {},
            add: () => {},
        }),
        getStage: () => ({
            width: () => 1000,
            height: () => 800,
            x: () => 0,
            y: () => 0,
            scaleX: () => 1,
            scaleY: () => 1,
            getPointerPosition: () => ({ x: 0, y: 0 }),
        }),
    };

    const manager = new ImageManager(mockCanvasManager);
    return { manager, getBatchDrawCalls: () => batchDrawCalls };
}

function createMockImage(x = 100, y = 100, width = 400, height = 300, scaleX = 1, scaleY = 1) {
    const konvaImg = new MockKonvaNode({ x, y, width, height, scaleX, scaleY });
    konvaImg._frame = new MockKonvaNode();
    konvaImg._handle = new MockKonvaNode();
    konvaImg._lastX = x;
    konvaImg._lastY = y;
    konvaImg._cp_points = [
        new MockKonvaNode({ 'cp-meta': { side: 'top', offset: 0.5 } }),
        new MockKonvaNode({ 'cp-meta': { side: 'right', offset: 0.5 } }),
    ];
    return konvaImg;
}

test('ImageManager.updateDimensions scales image and clamps dimensions to >= 150 px', () => {
    const { manager, getBatchDrawCalls } = createMockImageManager();
    const konvaImg = createMockImage(100, 100, 400, 200, 1, 1);

    let scaledEventImg = null;
    manager.onImageScaled = (img) => {
        scaledEventImg = img;
    };

    // 1. Normal scale to 600x400
    assert.equal(typeof manager.updateDimensions, 'function', 'updateDimensions must be a function');
    manager.updateDimensions(konvaImg, 600, 400);

    assert.equal(konvaImg.scale().x, 600 / 400, 'scaleX should be 1.5');
    assert.equal(konvaImg.scale().y, 400 / 200, 'scaleY should be 2.0');
    assert.equal(scaledEventImg, konvaImg, 'onImageScaled callback must be dispatched');
    assert.ok(getBatchDrawCalls() > 0, 'batchDraw should be called');

    // 2. Clamping scenario: requesting 80x50 MUST clamp to 150x150
    manager.updateDimensions(konvaImg, 80, 50);
    assert.equal(konvaImg.scale().x, 150 / 400, 'scaleX clamped to 150 / 400 (0.375)');
    assert.equal(konvaImg.scale().y, 150 / 200, 'scaleY clamped to 150 / 200 (0.75)');
});

test('ImageManager.updateDimensions updates selection frame, handle, and connection points', () => {
    const { manager } = createMockImageManager();
    const konvaImg = createMockImage(100, 100, 400, 200, 1, 1);

    manager.updateDimensions(konvaImg, 600, 400);

    const padding = 10;
    // Frame size should be width*scaleX + padding*2, height*scaleY + padding*2
    assert.equal(konvaImg._frame.size().width, 600 + padding * 2);
    assert.equal(konvaImg._frame.size().height, 400 + padding * 2);

    // Handle position should be x + width*scaleX, y + height*scaleY
    assert.equal(konvaImg._handle.position().x, 100 + 600);
    assert.equal(konvaImg._handle.position().y, 100 + 400);

    // Top CP point: left = 100 - 10 = 90; width = 620; offset = 0.5 -> x = 90 + 310 = 400; top = 90
    const topCp = konvaImg._cp_points[0];
    assert.equal(topCp.position().x, 400);
    assert.equal(topCp.position().y, 90);
});

test('ImageManager.updatePosition repositions image, calculates delta, and dispatches onImageMoved', () => {
    const { manager, getBatchDrawCalls } = createMockImageManager();
    const konvaImg = createMockImage(100, 100, 400, 200, 1, 1);

    let movedEventData = null;
    manager.onImageMoved = (img, dx, dy) => {
        movedEventData = { img, dx, dy };
    };

    assert.equal(typeof manager.updatePosition, 'function', 'updatePosition must be a function');
    manager.updatePosition(konvaImg, 150, 180);

    assert.equal(konvaImg.x(), 150);
    assert.equal(konvaImg.y(), 180);
    assert.deepEqual(movedEventData, { img: konvaImg, dx: 50, dy: 80 });
    assert.ok(getBatchDrawCalls() > 0, 'batchDraw should be called');

    // Overlays updated
    const padding = 10;
    assert.equal(konvaImg._frame.position().x, 150 - padding);
    assert.equal(konvaImg._frame.position().y, 180 - padding);
    assert.equal(konvaImg._handle.position().x, 150 + 400);
    assert.equal(konvaImg._handle.position().y, 180 + 200);
});

test('ImageManager.updatePosition synchronizes _lastX and _lastY baseline drag coordinates', () => {
    const { manager } = createMockImageManager();
    const konvaImg = createMockImage(100, 100, 400, 200, 1, 1);

    assert.equal(konvaImg._lastX, 100);
    assert.equal(konvaImg._lastY, 100);

    manager.updatePosition(konvaImg, 250, 320);

    assert.equal(konvaImg._lastX, 250, '_lastX must be synchronized to new X to prevent drag jump');
    assert.equal(konvaImg._lastY, 320, '_lastY must be synchronized to new Y to prevent drag jump');
});

test('ImageManager._updateOverlaysForImage works standalone and synchronizes frame, handle, and CPs', () => {
    const { manager } = createMockImageManager();
    const konvaImg = createMockImage(50, 60, 200, 200, 1, 1);

    assert.equal(typeof manager._updateOverlaysForImage, 'function', '_updateOverlaysForImage must be a function');
    manager._updateOverlaysForImage(konvaImg);

    const padding = 10;
    assert.equal(konvaImg._frame.position().x, 50 - padding);
    assert.equal(konvaImg._frame.position().y, 60 - padding);
    assert.equal(konvaImg._handle.position().x, 50 + 200);
    assert.equal(konvaImg._handle.position().y, 60 + 200);
});
