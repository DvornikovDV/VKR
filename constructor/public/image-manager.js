// image-manager.js
// Менеджер графических ресурсов мнемосхемы (изображения фонов/установок).

const HANDLE_RADIUS = 6; // Радиус точки управления габаритами
const FRAME_PADDING = 10; // Отступ рамки выделения от границ изображения

class ImageManager {
    constructor(canvasManager) {
        this.canvasManager = canvasManager;
        this.images = [];
        this.selectedImage = null;
        this.onImageSelected = null; // Callback выбора изображения для UIController
        this.onImageMoved = null; // Callback перемещения изображения
        this.onImageScaled = null; // Callback масштабирования изображения
        this.onImageDeleted = null; // Callback удаления изображения
        this.onContextMenuRequested = null; // Callback вызова контекстного меню
        this.onFrameDoubleClick = null; // Callback двойного клика по рамке выделения
    }



    /** Загрузка и отрисовка изображения на холсте из строки Base64.
     * Вход: dataUrl (String). */
    addImageFromBase64(dataUrl) {
        const stage = this.canvasManager.getStage();
        const layer = this.canvasManager.getLayer();
        const imgObj = new Image();

        imgObj.onload = () => {
            const konvaImg = new Konva.Image({
                image: imgObj,
                x: stage.width() / 2 - imgObj.width / 2,
                y: stage.height() / 2 - imgObj.height / 2,
                draggable: true
            });

            // Инициализация идентификаторов узла
            konvaImg._id = 'img_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
            konvaImg._cp_points = []; // Хранилище точек соединения узла

            // Сохранение идентификатора в атрибутах узла для поиска
            konvaImg.setAttr('imageId', konvaImg._id);

            const imagesGroup = this.canvasManager?.getImagesGroup?.() || layer;
            imagesGroup.add(konvaImg);
            this.attachSelectionFrame(konvaImg);
            this.attachContextMenu(konvaImg);
            layer.draw();
            this.images.push(konvaImg);
        };

        imgObj.src = dataUrl;
    }

    /** Удаление графического узла изображения с холста.
     * Вход: konvaImg (Konva.Image). */
    deleteImage(konvaImg) {
        if (!konvaImg) return;

        const layer = this.canvasManager.getLayer();
        const imageId = konvaImg.getAttr('imageId');

        // Оповещение контроллеров об удалении узла
        if (this.onImageDeleted && imageId) {
            this.onImageDeleted(imageId);
        }

        // Удаление элементов визуального выделения
        if (konvaImg._frame) { konvaImg._frame.destroy(); }
        if (konvaImg._handle) { konvaImg._handle.destroy(); }

        // Каскадное удаление зависимых точек соединения
        if (Array.isArray(konvaImg._cp_points)) {
            konvaImg._cp_points.forEach(point => {
                if (this.onPointDeleteRequest) {
                    this.onPointDeleteRequest(point);
                } else {
                    point.destroy(); // Фолбэк при отсутствии подписки координатора
                }
            });
            konvaImg._cp_points = [];
        }

        konvaImg.destroy();

        const index = this.images.indexOf(konvaImg);
        if (index > -1) { this.images.splice(index, 1); }

        layer.batchDraw();
    }

    /** Инициализация рамки выделения для графического узла.
     * Вход: konvaImg (Konva.Image). */
    attachSelectionFrame(konvaImg) {
        const layer = this.canvasManager.getLayer();
        const padding = FRAME_PADDING;

        // Инициализация контура рамки вокруг узла
        const frame = new Konva.Rect({
            x: konvaImg.x() - padding,
            y: konvaImg.y() - padding,
            width: konvaImg.width() * konvaImg.scaleX() + padding * 2,
            height: konvaImg.height() * konvaImg.scaleY() + padding * 2,
            stroke: '#000',
            strokeWidth: Math.max(2, HANDLE_RADIUS),
            cornerRadius: 6,
            listening: true,
            draggable: true
        });
        frame.fillEnabled(false);
        frame.hitStrokeWidth(20);

        // Инициализация элемента управления масштабом
        const handle = new Konva.Circle({
            radius: HANDLE_RADIUS,
            fill: '#007bff',
            stroke: '#fff',
            strokeWidth: 1,
            draggable: true,
        });
        handle.visible(false);

        // Связывание оверлеев и базовых координат перемещения
        konvaImg._frame = frame;
        konvaImg._handle = handle;
        konvaImg._lastX = konvaImg.x();
        konvaImg._lastY = konvaImg.y();

        this._updateOverlaysForImage(konvaImg);

        handle.on('dragmove', () => {
            const minW = 150;
            const minH = 150;
            const minScaleX = minW / konvaImg.width();
            const minScaleY = minH / konvaImg.height();

            const newScaleX = Math.max(minScaleX, (handle.x() - konvaImg.x()) / konvaImg.width());
            const newScaleY = Math.max(minScaleY, (handle.y() - konvaImg.y()) / konvaImg.height());

            konvaImg.scale({ x: newScaleX, y: newScaleY });
            this._updateOverlaysForImage(konvaImg); // Принудительно корректируем позицию handle, если вышли за границы

            if (this.onImageScaled) this.onImageScaled(konvaImg);
            layer.batchDraw();
        });

        // Обработчик события перемещения изображения
        konvaImg.on('dragmove', () => {
            const currentX = konvaImg.x();
            const currentY = konvaImg.y();
            const deltaX = currentX - (typeof konvaImg._lastX === 'number' ? konvaImg._lastX : currentX);
            const deltaY = currentY - (typeof konvaImg._lastY === 'number' ? konvaImg._lastY : currentY);

            this._updateOverlaysForImage(konvaImg);

            if (this.onImageMoved) {
                this.onImageMoved(konvaImg, deltaX, deltaY);
            }

            konvaImg._lastX = currentX;
            konvaImg._lastY = currentY;
            layer.batchDraw();
        });

        // Обработчик события перемещения рамки выделения
        frame.on('dragmove', () => {
            const newX = frame.x() + padding;
            const newY = frame.y() + padding;
            const deltaX = newX - konvaImg.x();
            const deltaY = newY - konvaImg.y();

            konvaImg.position({ x: newX, y: newY });
            konvaImg._lastX = newX;
            konvaImg._lastY = newY;
            this._updateOverlaysForImage(konvaImg);

            if (this.onImageMoved) {
                this.onImageMoved(konvaImg, deltaX, deltaY);
            }

            layer.batchDraw();
        });

        // Обработчик события выделения узла
        const selectHandler = () => {
            if (this.onImageSelected) { this.onImageSelected(konvaImg, frame, handle); }
        };

        konvaImg.on('mousedown', (e) => { e.cancelBubble = true; });
        konvaImg.on('click', selectHandler);
        frame.on('mousedown', (e) => { e.cancelBubble = true; });
        frame.on('click', selectHandler);

        frame.on('dblclick', (e) => {
            e.cancelBubble = true;
            if (this.onFrameDoubleClick) { this.onFrameDoubleClick(konvaImg, frame); }
        });

        const overlayGroup = this.canvasManager?.getOverlayGroup?.() || layer;
        overlayGroup.add(frame);
        overlayGroup.add(handle);
    }

    /** Обновление положения и размеров рамки выделения, ручки масштабирования и точек соединения.
     * Вход: konvaImg (Konva.Image). */
    _updateOverlaysForImage(konvaImg) {
        if (!konvaImg) return;
        const padding = FRAME_PADDING;
        const scaleX = typeof konvaImg.scaleX === 'function' ? konvaImg.scaleX() : 1;
        const scaleY = typeof konvaImg.scaleY === 'function' ? konvaImg.scaleY() : 1;
        const width = typeof konvaImg.width === 'function' ? konvaImg.width() : 0;
        const height = typeof konvaImg.height === 'function' ? konvaImg.height() : 0;
        const currentW = width * scaleX;
        const currentH = height * scaleY;
        const currentX = typeof konvaImg.x === 'function' ? konvaImg.x() : 0;
        const currentY = typeof konvaImg.y === 'function' ? konvaImg.y() : 0;

        if (konvaImg._frame) {
            konvaImg._frame.position({
                x: currentX - padding,
                y: currentY - padding,
            });
            konvaImg._frame.size({
                width: currentW + padding * 2,
                height: currentH + padding * 2,
            });
        }

        if (konvaImg._handle) {
            konvaImg._handle.position({
                x: currentX + currentW,
                y: currentY + currentH,
            });
        }

        if (Array.isArray(konvaImg._cp_points)) {
            konvaImg._cp_points.forEach((pt) => {
                const meta = pt.getAttr ? pt.getAttr('cp-meta') : null;
                if (meta) {
                    const xy = this.sideAndOffsetToXY(konvaImg, meta.side, meta.offset);
                    pt.position(xy);
                }
            });
        }
    }

    /** Программное изменение размеров изображения с ограничением >= 150 px.
     * Вход: konvaImg (Konva.Image), newWidth (Number), newHeight (Number). */
    updateDimensions(konvaImg, newWidth, newHeight) {
        if (!konvaImg) return;

        const scaleX = typeof konvaImg.scaleX === 'function' ? konvaImg.scaleX() : 1;
        const scaleY = typeof konvaImg.scaleY === 'function' ? konvaImg.scaleY() : 1;
        const naturalW = typeof konvaImg.width === 'function' ? konvaImg.width() : 1;
        const naturalH = typeof konvaImg.height === 'function' ? konvaImg.height() : 1;

        const currentW = naturalW * scaleX;
        const currentH = naturalH * scaleY;

        const parsedW = Number(newWidth);
        const parsedH = Number(newHeight);
        const targetW = Math.max(150, !Number.isNaN(parsedW) && newWidth !== null && newWidth !== undefined ? parsedW : currentW);
        const targetH = Math.max(150, !Number.isNaN(parsedH) && newHeight !== null && newHeight !== undefined ? parsedH : currentH);

        const newScaleX = targetW / naturalW;
        const newScaleY = targetH / naturalH;

        konvaImg.scale({ x: newScaleX, y: newScaleY });
        this._updateOverlaysForImage(konvaImg);

        if (this.onImageScaled) {
            this.onImageScaled(konvaImg);
        }

        const layer = this.canvasManager?.getLayer?.();
        if (layer) {
            layer.batchDraw();
        }
    }

    /** Программное изменение позиции изображения с обновлением дельты и базовых координат.
     * Вход: konvaImg (Konva.Image), newX (Number), newY (Number). */
    updatePosition(konvaImg, newX, newY) {
        if (!konvaImg) return;

        const currentX = typeof konvaImg.x === 'function' ? konvaImg.x() : 0;
        const currentY = typeof konvaImg.y === 'function' ? konvaImg.y() : 0;

        const parsedX = Number(newX);
        const parsedY = Number(newY);
        const targetX = !Number.isNaN(parsedX) && newX !== null && newX !== undefined ? parsedX : currentX;
        const targetY = !Number.isNaN(parsedY) && newY !== null && newY !== undefined ? parsedY : currentY;

        const deltaX = targetX - currentX;
        const deltaY = targetY - currentY;

        konvaImg.position({ x: targetX, y: targetY });
        konvaImg._lastX = targetX;
        konvaImg._lastY = targetY;

        this._updateOverlaysForImage(konvaImg);

        if (this.onImageMoved) {
            this.onImageMoved(konvaImg, deltaX, deltaY);
        }

        const layer = this.canvasManager?.getLayer?.();
        if (layer) {
            layer.batchDraw();
        }
    }

    /** Привязка вызова контекстного меню (ПКМ) к графическому узлу.
     * Вход: konvaImg (Konva.Image). */
    attachContextMenu(konvaImg) {
        konvaImg.on('contextmenu', (e) => {
            e.evt.preventDefault();
            const imageId = konvaImg.getAttr('imageId');
            if (!imageId) return;

            const stagePos = this.canvasManager.getStage().getPointerPosition();
            if (!stagePos) return;

            const stage = this.canvasManager.getStage();
            const pos = {
                x: (stagePos.x - stage.x()) / stage.scaleX(),
                y: (stagePos.y - stage.y()) / stage.scaleY()
            };

            // Делегирование вызова контекстного меню контроллеру
            if (this.onContextMenuRequested) {
                this.onContextMenuRequested(imageId, konvaImg, pos, e.evt.clientX, e.evt.clientY);
            }
        });
    }

    /** Расчет абсолютных координат точки по стороне и смещению.
     * Вход: imageNode (Konva.Image), side (String), offset (Number).
     * Выход: Координаты (Object {x, y}). */
    sideAndOffsetToXY(imageNode, side, offset) {
        const left = imageNode.x() - FRAME_PADDING;
        const top = imageNode.y() - FRAME_PADDING;
        const width = imageNode.width() * imageNode.scaleX() + FRAME_PADDING * 2;
        const height = imageNode.height() * imageNode.scaleY() + FRAME_PADDING * 2;

        switch (side) {
            case 'top': return { x: left + width * offset, y: top };
            case 'right': return { x: left + width, y: top + height * offset };
            case 'bottom': return { x: left + width * offset, y: top + height };
            case 'left':
            default: return { x: left, y: top + height * offset };
        }
    }

    /** Получение массива всех загруженных изображений.
     * Выход: Массив изображений (Array). */
    getImages() {
        return this.images;
    }

    /** Поиск изображения по идентификатору.
     * Вход: imageId (String).
     * Выход: Изображение (Konva.Image) или null. */
    getImage(imageId) {
        return this.images.find(img => img.getAttr('imageId') === imageId) || null;
    }

    /** Очистка массива изображений менеджера. */
    clear() {
        this.images = [];
        this.selectedImage = null;
    }
}

export { ImageManager };
