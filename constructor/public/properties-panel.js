// properties-panel.js
// Управление панелью свойств для изображений, точек, соединений и виджетов.

// Константы валидации для каждого типа свойства.
const VALIDATION_RULES = {
    x: { min: -Infinity, max: Infinity, type: 'integer' },
    y: { min: -Infinity, max: Infinity, type: 'integer' },
    width: { min: 10, max: 5000, type: 'integer' },
    height: { min: 10, max: 5000, type: 'integer' },
    fontSize: { min: 8, max: 48, type: 'integer' },
    radius: { min: 5, max: 100, type: 'integer' },
    min: { min: -Infinity, max: Infinity, type: 'number' },
    max: { min: -Infinity, max: Infinity, type: 'number' },
    step: { min: 0.1, max: Infinity, type: 'float' },
    maxLength: { min: 1, max: 1000, type: 'integer' },
    borderWidth: { min: 1, max: 10, type: 'integer' },
    value: { min: -Infinity, max: Infinity, type: 'number' },
    currentValue: { min: -Infinity, max: Infinity, type: 'number' }
};

// Вспомогательные функции для генерации HTML-разметки.
function createColorProperty(label, propName, value) {
    return `
    <div class="mb-1">
      <label class="form-label small">${label}</label>
      <input type="color" class="form-control form-control-color widget-prop-input" data-prop="${propName}" value="${value}">
    </div>`;
}

function createNumberProperty(label, propName, value, min = '', max = '', step = '') {
    const minAttr = min !== '' && min !== null && min !== undefined ? `min="${min}"` : '';
    const maxAttr = max !== '' && max !== null && max !== undefined ? `max="${max}"` : '';
    const stepAttr = step !== '' && step !== null && step !== undefined ? `step="${step}"` : '';
    return `
    <div class="mb-1">
      <label class="form-label small">${label}</label>
      <input type="number" class="form-control form-control-sm widget-prop-input" data-prop="${propName}" value="${value}" ${minAttr} ${maxAttr} ${stepAttr}>
    </div>`;
}

function createImageNumberProperty(label, propName, value, min = '', max = '', step = '') {
    const minAttr = min !== '' && min !== null && min !== undefined ? `min="${min}"` : '';
    const maxAttr = max !== '' && max !== null && max !== undefined ? `max="${max}"` : '';
    const stepAttr = step !== '' && step !== null && step !== undefined ? `step="${step}"` : '';
    return `
    <div class="mb-1">
      <label class="form-label small">${label}</label>
      <input type="number" class="form-control form-control-sm image-prop-input" data-prop="${propName}" value="${value}" ${minAttr} ${maxAttr} ${stepAttr}>
    </div>`;
}

function createTextProperty(label, propName, value, placeholder = '') {
    const placeholderAttr = placeholder ? `placeholder="${placeholder}"` : '';
    return `
    <div class="mb-1">
      <label class="form-label small">${label}</label>
      <input type="text" class="form-control form-control-sm widget-prop-input" data-prop="${propName}" value="${value}" ${placeholderAttr}>
    </div>`;
}

function createSizeAndColorProperties(widget) {
    const fontSize = widget.fontSize || 14;
    const color = widget.color || '#000000';
    const bgColor = widget.backgroundColor || (widget.type?.includes('input') ? '#ffffff' : '#f5f5f5');
    const borderColor = widget.borderColor || '#cccccc';

    return `
    ${createNumberProperty('Размер шрифта', 'fontSize', fontSize, 8, 48)}
    ${createColorProperty('Цвет текста', 'color', color)}
    ${createColorProperty('Цвет фона', 'backgroundColor', bgColor)}
    ${createColorProperty('Цвет границы', 'borderColor', borderColor)}`;
}

function createInputParametersSection(widget) {
    let html = '';

    if (widget.type === 'number-input' || widget.type === 'text-input') {
        html += '<div class="mb-2 mt-3"><strong>Параметры ввода</strong></div>';
    }

    if (widget.type === 'number-input') {
        const min = widget.min ?? 0;
        const max = widget.max ?? 100;
        const step = widget.step ?? 1;
        const currentValue = widget.currentValue ?? min;
        html += `
    ${createNumberProperty('Min', 'min', min)}
    ${createNumberProperty('Max', 'max', max)}
    ${createNumberProperty('Step', 'step', step, '', '', '0.1')}
    ${createNumberProperty('Текущее значение', 'currentValue', currentValue)}`;
    } else if (widget.type === 'text-input') {
        const maxLength = widget.maxLength ?? 50;
        const pattern = widget.pattern || '.*';
        const placeholder = widget.placeholder || 'Ввод текста';
        html += `
    ${createNumberProperty('Max длина', 'maxLength', maxLength, 1)}
    ${createTextProperty('Паттерн (regex)', 'pattern', pattern, '.*')}
    ${createTextProperty('Placeholder', 'placeholder', placeholder)}`;
    } else if (widget.type === 'led') {
        const radius = widget.radius || 20;
        html += '<div class="mb-2 mt-3"><strong>Дополнительные свойства</strong></div>';
        html += `
    ${createNumberProperty('Радиус', 'radius', radius, 5, 100)}`;
    }

    return html;
}

function createControlParametersSection(widget) {
    let html = '<div class="mb-2 mt-3"><strong>Параметры управления</strong></div>';

    if (widget.type === 'toggle') {
        const labelOn = widget.labelOn || 'ON';
        const labelOff = widget.labelOff || 'OFF';
        html += `
    ${createTextProperty('Метка ON', 'labelOn', labelOn)}
    ${createTextProperty('Метка OFF', 'labelOff', labelOff)}`;
    } else if (widget.type === 'button') {
        const text = widget.text || 'Button';
        html += `
    ${createTextProperty('Текст кнопки', 'text', text)}`;
    } else if (widget.type === 'slider') {
        const min = widget.min ?? 0;
        const max = widget.max ?? 100;
        const step = widget.step ?? 1;
        const value = widget.value ?? (min + max) / 2;
        html += `
    ${createNumberProperty('Min', 'min', min)}
    ${createNumberProperty('Max', 'max', max)}
    ${createNumberProperty('Step', 'step', step, '', '', '1')}
    ${createNumberProperty('Текущее значение', 'value', value)}`;
    }

    return html;
}

/** Функция валидации и автокоррекции значения. 
 * Вход: widget (Object), propName (String), value (String|Number). 
 * Выход: скорректированное значение (Number|String) или null. */
function validateAndAutoCorrectValue(widget, propName, value) {
    let rules = VALIDATION_RULES[propName];
    if (!rules) return value; // Возврат исходного значения при отсутствии правил валидации

    // Клонирование правил для локальной модификации
    rules = { ...rules };

    // Динамическая адаптация минимальных размеров по типу виджета
    if (propName === 'width' || propName === 'height') {
        if (widget.type === 'button') {
            rules.min = 20;
        } else if (widget.type === 'toggle') {
            rules.min = propName === 'width' ? 40 : 20;
        } else if (widget.type === 'slider') {
            rules.min = propName === 'width' ? 50 : 30;
        }
    }

    let numValue;
    if (rules.type === 'integer') {
        numValue = parseInt(value);
    } else if (rules.type === 'float') {
        numValue = parseFloat(value);
    } else if (rules.type === 'number') {
        numValue = Number(value);
    } else {
        return value;
    }

    // Исключение нечисловых значений
    if (isNaN(numValue)) {
        return null; // Ошибка
    }

    // Ограничение значения диапазоном [min, max]
    if (numValue < rules.min) {
        return rules.min;
    }
    if (numValue > rules.max) {
        return rules.max;
    }

    return numValue;
}

class PropertiesPanel {
    constructor(canvasManager, options = {}) {
        this.canvasManager = canvasManager;
        this.container = options.containerElement || document.getElementById('properties-content');
        this.selectedImage = null;
        this.selectedWidget = null;
        this.bindingsManager = null;
        this.onWidgetUpdated = null; // Callback изменения свойств для UIController
        this.onWidgetPositionOrSizeChange = null; // Callback изменения геометрии для UIController
        this.onImagePositionOrSizeChange = null; // Callback изменения геометрии изображения для UIController
        this.onBindingsChanged = null; // Callback изменения привязок (телеметрии или команд) для UIController
    }

    /** Установка ссылки на BindingsManager. 
     * Вход: bindingsManager (Object). */
    setBindingsManager(bindingsManager) {
        this.bindingsManager = bindingsManager;
    }

    getAllowedCommandTypes(widgetType) {
        if (widgetType === 'toggle') return ['set_bool'];
        if (widgetType === 'slider' || widgetType === 'number-input') return ['set_number'];
        if (widgetType === 'button') return ['set_bool', 'set_number'];
        return [];
    }

    getAllowedCommandType(widgetType) {
        const types = this.getAllowedCommandTypes(widgetType);
        return types.length === 1 ? types[0] : null;
    }

    isCommandTypeAllowedForWidget(widgetType, commandType) {
        return this.getAllowedCommandTypes(widgetType).includes(commandType);
    }

    /**
     * Return filtered command options from the catalog for the given allowed commandType(s).
     * Options come exclusively from bindingsManager.availableCommandOptions.
     * @param {string|string[]} allowedCommandTypes
     * @returns {Array<{deviceId, commandType, label}>}
     */
    getCommandTargetOptions(allowedCommandTypes) {
        const allowedTypes = Array.isArray(allowedCommandTypes)
            ? allowedCommandTypes
            : allowedCommandTypes
                ? [allowedCommandTypes]
                : [];
        if (allowedTypes.length === 0) return [];
        if (!this.bindingsManager || !Array.isArray(this.bindingsManager.availableCommandOptions)) {
            return [];
        }
        return this.bindingsManager.availableCommandOptions.filter(
            (opt) => opt && allowedTypes.includes(opt.commandType)
        );
    }

    getCommandOptionValue(option) {
        if (!option || typeof option.deviceId !== 'string' || typeof option.commandType !== 'string') {
            return '';
        }

        return `${option.commandType}:${encodeURIComponent(option.deviceId)}`;
    }

    getCommandOptionByValue(widget, value) {
        if (!widget || typeof value !== 'string' || value.length === 0) {
            return null;
        }

        const separatorIndex = value.indexOf(':');
        if (separatorIndex <= 0) {
            return null;
        }

        const commandType = value.slice(0, separatorIndex);
        let deviceId = '';
        try {
            deviceId = decodeURIComponent(value.slice(separatorIndex + 1));
        } catch (_error) {
            return null;
        }

        return this.getCommandTargetOptions(this.getAllowedCommandTypes(widget.type)).find(
            (option) =>
                option &&
                option.deviceId === deviceId &&
                option.commandType === commandType,
        ) || null;
    }

    getSelectedCommandOption(widget) {
        if (!widget || !this.bindingsManager || typeof this.bindingsManager.getCommandBindingForWidget !== 'function') {
            return null;
        }

        const commandBinding = this.bindingsManager.getCommandBindingForWidget(widget.id);
        if (!commandBinding || !this.isCommandTypeAllowedForWidget(widget.type, commandBinding.commandType)) {
            return null;
        }

        return this.getCommandOptionForBinding(commandBinding);
    }

    getCommandOptionValueType(commandOption) {
        const catalogValueType = this.normalizeMetricValueType(commandOption && commandOption.valueType);
        if (catalogValueType) {
            return catalogValueType;
        }

        if (commandOption && commandOption.commandType === 'set_bool') return 'boolean';
        if (commandOption && commandOption.commandType === 'set_number') return 'number';
        return null;
    }

    getFiniteCatalogNumber(value) {
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    validateCommandPresetValue(rawValue, commandOption) {
        if (!commandOption) {
            return { valid: false };
        }

        if (rawValue === '') {
            return { valid: true, cleared: true };
        }

        const valueType = this.getCommandOptionValueType(commandOption);
        if (valueType === 'boolean') {
            if (rawValue === true || rawValue === 'true') {
                return { valid: true, value: true };
            }
            if (rawValue === false || rawValue === 'false') {
                return { valid: true, value: false };
            }
            return { valid: false };
        }

        if (valueType === 'number') {
            const value = typeof rawValue === 'number' ? rawValue : Number(rawValue);
            if (!Number.isFinite(value)) {
                return { valid: false };
            }

            const min = this.getFiniteCatalogNumber(commandOption.min);
            const max = this.getFiniteCatalogNumber(commandOption.max);
            if (min !== null && value < min) {
                return { valid: false };
            }
            if (max !== null && value > max) {
                return { valid: false };
            }

            return { valid: true, value };
        }

        return { valid: false };
    }

    applyCommandPresetValue(widget, rawValue) {
        if (!widget || widget.type !== 'button') {
            return false;
        }

        const commandOption = this.getSelectedCommandOption(widget);
        const validation = this.validateCommandPresetValue(rawValue, commandOption);
        if (!validation.valid) {
            return false;
        }

        if (validation.cleared) {
            delete widget.commandValue;
        } else {
            widget.commandValue = validation.value;
        }

        this.notifyWidgetConfigChanged(widget);
        return true;
    }

    notifyWidgetConfigChanged(widget) {
        const layer = this.canvasManager ? this.canvasManager.getLayer() : null;
        if (layer && widget && typeof widget.render === 'function') {
            widget.render(layer);
            layer.batchDraw();
        }
        if (this.onWidgetUpdated) this.onWidgetUpdated(widget);
    }

    normalizeMetricValueType(valueType) {
        if (valueType === 'boolean' || valueType === 'number' || valueType === 'string') {
            return valueType;
        }

        return null;
    }

    getRawAvailableDevices() {
        if (!this.bindingsManager || !this.bindingsManager.selectedMachineId || !Array.isArray(this.bindingsManager.allDevices)) {
            return [];
        }

        return this.bindingsManager.allDevices.filter(
            (device) => device.machineId === this.bindingsManager.selectedMachineId,
        );
    }

    getCommandOptionForBinding(commandBinding) {
        if (!commandBinding || !this.bindingsManager || !Array.isArray(this.bindingsManager.availableCommandOptions)) {
            return null;
        }

        return this.bindingsManager.availableCommandOptions.find(
            (option) =>
                option &&
                option.deviceId === commandBinding.deviceId &&
                option.commandType === commandBinding.commandType,
        ) || null;
    }

    getReportedBindingConstraint(widget) {
        if (!widget) return null;

        if (this.bindingsManager && typeof this.bindingsManager.getCommandBindingForWidget === 'function') {
            const commandBinding = this.bindingsManager.getCommandBindingForWidget(widget.id);
            const commandOption = this.getCommandOptionForBinding(commandBinding);
            if (commandOption) {
                return {
                    deviceId: commandOption.deviceId,
                    metric: typeof commandOption.reportedMetric === 'string' && commandOption.reportedMetric.trim()
                        ? commandOption.reportedMetric.trim()
                        : null,
                    valueType: this.normalizeMetricValueType(commandOption.valueType)
                };
            }
        }

        if (widget.type === 'led') {
            return { valueType: 'boolean' };
        }

        return null;
    }

    getMetricValueType(deviceId, metric) {
        if (!deviceId || !metric) return null;

        if (this.bindingsManager && Array.isArray(this.bindingsManager.availableDeviceMetrics)) {
            const metricEntry = this.bindingsManager.availableDeviceMetrics.find(
                (entry) => entry && entry.deviceId === deviceId && entry.metric === metric,
            );
            const normalizedFromCatalog = this.normalizeMetricValueType(metricEntry && metricEntry.valueType);
            if (normalizedFromCatalog) {
                return normalizedFromCatalog;
            }
        }

        const device = this.getRawAvailableDevices().find((entry) => entry.id === deviceId);
        if (!device || !Array.isArray(device.metrics)) {
            return null;
        }

        const metricEntry = device.metrics.find((entry) => {
            if (typeof entry === 'string') {
                return entry === metric;
            }

            if (!entry || typeof entry !== 'object') {
                return false;
            }

            return (entry.key || entry.metric || entry.label) === metric;
        });

        return this.normalizeMetricValueType(metricEntry && typeof metricEntry === 'object' ? metricEntry.valueType : null);
    }

    doesMetricMatchConstraint(deviceId, metric, constraint) {
        if (!constraint) return true;

        if (constraint.deviceId && deviceId !== constraint.deviceId) {
            return false;
        }

        if (constraint.metric && metric !== constraint.metric) {
            return false;
        }

        if (!constraint.valueType) {
            return true;
        }

        const valueType = this.getMetricValueType(deviceId, metric);
        if (!valueType && constraint.metric && metric === constraint.metric) {
            return true;
        }

        return valueType === constraint.valueType;
    }

    deviceHasCompatibleReportedMetric(deviceId, widget) {
        return this.getAvailableMetricsForDevice(deviceId, widget).length > 0;
    }

    syncReportedBindingForCommand(widget) {
        const constraint = this.getReportedBindingConstraint(widget);
        if (!constraint || !constraint.deviceId || !constraint.metric) {
            return;
        }

        this.setWidgetBinding(widget, constraint.deviceId, constraint.metric);
    }

    /**
     * Apply a command binding to the bindings manager for widgetId.
     * Clears the binding when deviceId is empty.
     * Fires onBindingsChanged after any state change.
     * @param {Object} widget
     * @param {string} deviceId
     * @param {string} commandType
     */
    setCommandBinding(widget, deviceId, commandType) {
        if (!this.bindingsManager || !widget) return;
        const widgetId = widget && widget.id;
        if (!deviceId) {
            if (typeof this.bindingsManager.removeCommand === 'function') {
                this.bindingsManager.removeCommand(widgetId);
            }
            if (widget.type === 'button') {
                delete widget.commandValue;
                this.notifyWidgetConfigChanged(widget);
            }
            if (this.onBindingsChanged) this.onBindingsChanged();
            return;
        }
        if (!this.isCommandTypeAllowedForWidget(widget.type, commandType)) {
            return;
        }

        const previousBinding = typeof this.bindingsManager.getCommandBindingForWidget === 'function'
            ? this.bindingsManager.getCommandBindingForWidget(widgetId)
            : null;
        if (typeof this.bindingsManager.assignCommand === 'function') {
            const assigned = this.bindingsManager.assignCommand(widgetId, deviceId, commandType);
            if (!assigned) {
                console.warn(`[PropertiesPanel] assignCommand returned false: deviceId=${deviceId}, commandType=${commandType}. Command not in active catalog.`);
            } else {
                const targetChanged = !previousBinding ||
                    previousBinding.deviceId !== deviceId ||
                    previousBinding.commandType !== commandType;
                if (widget.type === 'button' && targetChanged) {
                    delete widget.commandValue;
                    this.notifyWidgetConfigChanged(widget);
                }
                this.syncReportedBindingForCommand(widget);
            }
        }
        if (this.onBindingsChanged) this.onBindingsChanged();
    }

    /**
     * Build the HTML for the command-target section.
     * Only renders when the widget type has an allowed command type and catalog options exist.
     * @param {Object} widget
     * @returns {string} HTML fragment (may be empty string)
     */
    renderCommandTargetSection(widget) {
        const allowedCommandTypes = this.getAllowedCommandTypes(widget.type);
        if (allowedCommandTypes.length === 0) return '';

        const options = this.getCommandTargetOptions(allowedCommandTypes);
        if (options.length === 0) return '';

        const currentOption = this.getSelectedCommandOption(widget);
        const currentValue = currentOption ? this.getCommandOptionValue(currentOption) : '';

        const labelMap = { set_bool: 'set_bool (bool)', set_number: 'set_number (number)' };
        const typeLabel = allowedCommandTypes.map((type) => labelMap[type] || type).join(' / ');
        let html = `
            <div class="mb-2 mt-3"><strong>Цель команды</strong></div>
            <div class="small text-muted mb-1">Тип команды: <em>${typeLabel}</em></div>
            <div class="mb-1" id="cmd-target-section">
              <label class="form-label small">Устройство (команда):</label>
              <select id="command-target-select" class="form-control form-control-sm">
                <option value="">-- не привязано --</option>
        `;

        options.forEach((opt) => {
            const value = this.getCommandOptionValue(opt);
            const selected = currentValue === value ? 'selected' : '';
            const label = opt.label || `${opt.deviceId}/${opt.commandType}`;
            html += `<option value="${value}" ${selected}>${label} (${opt.commandType})</option>`;
        });

        html += `
              </select>
            </div>
        `;

        return html;
    }

    renderCommandPresetSection(widget) {
        if (!widget || widget.type !== 'button') {
            return '';
        }

        const commandOption = this.getSelectedCommandOption(widget);
        if (!commandOption) {
            return '';
        }

        const valueType = this.getCommandOptionValueType(commandOption);
        const validation = Object.prototype.hasOwnProperty.call(widget, 'commandValue')
            ? this.validateCommandPresetValue(widget.commandValue, commandOption)
            : { valid: false };

        if (valueType === 'boolean') {
            const selectedTrue = validation.valid && widget.commandValue === true ? 'selected' : '';
            const selectedFalse = validation.valid && widget.commandValue === false ? 'selected' : '';
            return `
            <div class="mb-2 mt-3" id="cmd-preset-section"><strong>Фиксированное значение</strong></div>
            <div class="mb-1">
              <label class="form-label small">Value:</label>
              <select id="command-preset-value-select" class="form-control form-control-sm">
                <option value="">-- выберите значение --</option>
                <option value="true" ${selectedTrue}>true</option>
                <option value="false" ${selectedFalse}>false</option>
              </select>
            </div>
        `;
        }

        if (valueType === 'number') {
            const min = this.getFiniteCatalogNumber(commandOption.min);
            const max = this.getFiniteCatalogNumber(commandOption.max);
            const minAttr = min !== null ? `min="${min}"` : '';
            const maxAttr = max !== null ? `max="${max}"` : '';
            const value = validation.valid && typeof widget.commandValue === 'number' ? widget.commandValue : '';
            return `
            <div class="mb-2 mt-3" id="cmd-preset-section"><strong>Фиксированное значение</strong></div>
            <div class="mb-1">
              <label class="form-label small">Value:</label>
              <input id="command-preset-value-input" type="number" class="form-control form-control-sm" value="${value}" ${minAttr} ${maxAttr}>
            </div>
        `;
        }

        return '';
    }

    normalizeBindingMetric(metric) {
        if (typeof metric !== 'string') {
            return null;
        }

        const trimmedMetric = metric.trim();
        return trimmedMetric.length > 0 ? trimmedMetric : null;
    }

    getAvailableDevices(widget = null) {
        const devices = this.getRawAvailableDevices();

        if (!widget) {
            return devices;
        }

        return devices.filter((device) => this.deviceHasCompatibleReportedMetric(device.id, widget));
    }

    getAvailableMetricsForDevice(deviceId, widget = null) {
        if (!deviceId) {
            return [];
        }

        const metrics = [];
        const pushMetric = (metricValue) => {
            const normalizedMetric = this.normalizeBindingMetric(metricValue);
            if (normalizedMetric) {
                metrics.push(normalizedMetric);
            }
        };

        if (this.bindingsManager && Array.isArray(this.bindingsManager.availableDeviceMetrics)) {
            this.bindingsManager.availableDeviceMetrics.forEach((entry) => {
                if (entry && entry.deviceId === deviceId) {
                    pushMetric(entry.metric);
                }
            });
        }

        if (metrics.length > 0) {
            const uniqueMetrics = Array.from(new Set(metrics));
            const constraint = this.getReportedBindingConstraint(widget);
            return uniqueMetrics.filter((metricKey) =>
                this.doesMetricMatchConstraint(deviceId, metricKey, constraint),
            );
        }

        const device = this.getRawAvailableDevices().find((entry) => entry.id === deviceId);
        if (!device) {
            return [];
        }

        if (Array.isArray(device.metrics)) {
            device.metrics.forEach((entry) => {
                if (typeof entry === 'string') {
                    pushMetric(entry);
                    return;
                }

                if (entry && typeof entry === 'object') {
                    pushMetric(entry.key || entry.metric || entry.label);
                }
            });
        }

        pushMetric(device.metric);

        const uniqueMetrics = Array.from(new Set(metrics));
        const constraint = this.getReportedBindingConstraint(widget);
        return uniqueMetrics.filter((metricKey) =>
            this.doesMetricMatchConstraint(deviceId, metricKey, constraint),
        );
    }

    setWidgetBinding(widget, deviceId, metric) {
        const resolvedDeviceId = typeof deviceId === 'string' && deviceId.length > 0 ? deviceId : null;
        if (!resolvedDeviceId) {
            widget.bindingId = null;
            widget.bindingMetric = null;
            widget.binding = null;
            return;
        }

        const availableMetrics = this.getAvailableMetricsForDevice(resolvedDeviceId, widget);
        let resolvedMetric = this.normalizeBindingMetric(metric);

        if (!resolvedMetric || !availableMetrics.includes(resolvedMetric)) {
            resolvedMetric = availableMetrics[0] || null;
        }

        if (!resolvedMetric) {
            widget.bindingId = null;
            widget.bindingMetric = null;
            widget.binding = null;
            return;
        }

        if (this.bindingsManager && typeof this.bindingsManager.canAssignDevice === 'function') {
            const isValidPair = this.bindingsManager.canAssignDevice(resolvedDeviceId, resolvedMetric);
            if (!isValidPair) {
                const fallbackMetric = availableMetrics.find((metricKey) =>
                    this.bindingsManager.canAssignDevice(resolvedDeviceId, metricKey),
                );

                if (!fallbackMetric) {
                    widget.bindingId = null;
                    widget.bindingMetric = null;
                    widget.binding = null;
                    return;
                }

                resolvedMetric = fallbackMetric;
            }
        }

        widget.bindingId = resolvedDeviceId;
        widget.bindingMetric = resolvedMetric;
        widget.binding = {
            deviceId: resolvedDeviceId,
            metric: resolvedMetric,
        };
    }

    /** Отображение свойств графического элемента. 
     * Вход: konvaImg (Konva.Image). */
    showPropertiesForImage(konvaImg) {
        if (!this.container) return;

        this.selectedImage = konvaImg;
        this.selectedWidget = null;
        const id = konvaImg._id || 'unknown';
        const width = (konvaImg.width() * konvaImg.scaleX()).toFixed(0);
        const height = (konvaImg.height() * konvaImg.scaleY()).toFixed(0);
        const x = konvaImg.x().toFixed(0);
        const y = konvaImg.y().toFixed(0);
        const pointCount = Array.isArray(konvaImg._cp_points) ? konvaImg._cp_points.length : 0;

        this.container.innerHTML = '' +
            '<div class="mb-2"><strong>Машина</strong></div>' +
            `<div class="small text-muted">ID: ${id}</div>` +
            '<div class="mb-2 mt-3"><strong>Позиция и размер</strong></div>' +
            createImageNumberProperty('X', 'x', x) +
            createImageNumberProperty('Y', 'y', y) +
            createImageNumberProperty('Ширина', 'width', width, 150) +
            createImageNumberProperty('Высота', 'height', height, 150) +
            `<div class="small text-muted mt-2">Точек соединения: ${pointCount}</div>`;

        this.attachImagePropertyListeners(konvaImg);
    }

    /**
     * Подключение обработчиков для полей свойств изображения.
     * @param {Object} konvaImg 
     */
    attachImagePropertyListeners(konvaImg) {
        if (!this.container) return;

        const inputs = this.container.querySelectorAll('.image-prop-input');
        const applyImageProp = (input, rawValue) => {
            const propName = input.getAttribute('data-prop');
            let numValue = parseInt(rawValue, 10);

            const getCurrentValue = (prop) => {
                if (prop === 'x') return Math.round(konvaImg.x());
                if (prop === 'y') return Math.round(konvaImg.y());
                if (prop === 'width') return Math.round(konvaImg.width() * konvaImg.scaleX());
                if (prop === 'height') return Math.round(konvaImg.height() * konvaImg.scaleY());
                return 0;
            };

            if (isNaN(numValue)) {
                input.value = getCurrentValue(propName);
                return;
            }

            if (propName === 'width' || propName === 'height') {
                numValue = Math.max(150, numValue);
            }

            input.value = numValue;

            if (typeof this.onImagePositionOrSizeChange === 'function') {
                this.onImagePositionOrSizeChange(konvaImg, propName, numValue);
            }
        };

        inputs.forEach((input) => {
            input.addEventListener('change', (e) => {
                const val = e?.target ? e.target.value : input.value;
                applyImageProp(input, val);
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    input.blur();
                }
            });
        });
    }

    /** Обновление панели свойств графического элемента. 
     * Вход: konvaImg (Konva.Image). */
    refreshImageProperties(konvaImg) {
        if (!this.container || !this.selectedImage || this.selectedImage !== konvaImg) {
            return;
        }

        const xInput = this.container.querySelector('.image-prop-input[data-prop="x"]');
        const yInput = this.container.querySelector('.image-prop-input[data-prop="y"]');
        const widthInput = this.container.querySelector('.image-prop-input[data-prop="width"]');
        const heightInput = this.container.querySelector('.image-prop-input[data-prop="height"]');

        if (!xInput || !yInput || !widthInput || !heightInput) {
            this.showPropertiesForImage(konvaImg);
            return;
        }

        const currentX = konvaImg.x().toFixed(0);
        const currentY = konvaImg.y().toFixed(0);
        const currentWidth = (konvaImg.width() * konvaImg.scaleX()).toFixed(0);
        const currentHeight = (konvaImg.height() * konvaImg.scaleY()).toFixed(0);

        const activeElement = typeof document !== 'undefined' ? document.activeElement : null;

        if (activeElement !== xInput) {
            xInput.value = currentX;
        }
        if (activeElement !== yInput) {
            yInput.value = currentY;
        }
        if (activeElement !== widthInput) {
            widthInput.value = currentWidth;
        }
        if (activeElement !== heightInput) {
            heightInput.value = currentHeight;
        }
    }

    /** Отображение свойств виджета. 
     * Вход: widget (Object). */
    showPropertiesForWidget(widget) {
        if (!this.container || !widget) return;

        this.selectedWidget = widget;
        this.selectedImage = null;

        const id = widget.id || 'unknown';
        const type = widget.type || 'unknown';
        const isBindableWidget = type !== 'label' && widget.isBindable !== false;
        const x = widget.x.toFixed(0);
        const y = widget.y.toFixed(0);
        const w = widget.width.toFixed(0);
        const h = widget.height.toFixed(0);
        const availableDevices = isBindableWidget ? this.getAvailableDevices(widget) : [];

        let bindingId = widget.bindingId || '';
        let bindingMetric = this.normalizeBindingMetric(widget.bindingMetric);
        const bindingDeviceExists = availableDevices.some((device) => device.id === bindingId);

        if (!bindingDeviceExists) {
            this.setWidgetBinding(widget, null, null);
            bindingId = '';
            bindingMetric = null;
        } else {
            const availableMetrics = this.getAvailableMetricsForDevice(bindingId, widget);
            if (!bindingMetric || !availableMetrics.includes(bindingMetric)) {
                this.setWidgetBinding(widget, bindingId, bindingMetric || null);
                bindingMetric = this.normalizeBindingMetric(widget.bindingMetric);
            }
        }

        let html = `
            <div class="mb-2"><strong>Виджет</strong></div>
            <div class="small text-muted">ID: ${id}</div>
            <div class="small">Тип: ${type}</div>
            
            <div class="mb-2 mt-3"><strong>Позиция и размер</strong></div>
            ${createNumberProperty('X', 'x', x)}
            ${createNumberProperty('Y', 'y', y)}`;

        // Исключение размерных свойств для индикаторов (свойство radius)
        if (type !== 'led') {
            html += `
            ${createNumberProperty('Ширина', 'width', w, 10)}
            ${createNumberProperty('Высота', 'height', h, 10)}`;
        }

        // Базовые свойства оформления
        html += '<div class="mb-2 mt-3"><strong>Оформление</strong></div>';

        if (type === 'led') {
            const colorOn = widget.colorOn || '#4caf50';
            const colorOff = widget.colorOff || '#cccccc';
            html += `
            ${createColorProperty('Цвет (горит)', 'colorOn', colorOn)}
            ${createColorProperty('Цвет (не горит)', 'colorOff', colorOff)}
            ${createColorProperty('Цвет границы', 'borderColor', widget.borderColor || '#999999')}`;
        } else if (type === 'label') {
            html += `
            ${createNumberProperty('Размер шрифта', 'fontSize', widget.fontSize || 14, 8, 48)}
            ${createColorProperty('Цвет текста', 'color', widget.color || '#000000')}`;
        } else if (type === 'number-display' || type === 'text-display' || type === 'number-input' || type === 'text-input' || type === 'button' || type === 'slider') {
            html += createSizeAndColorProperties(widget);
        } else if (type === 'toggle') {
            const colorOn = widget.backgroundColorOn || '#4caf50';
            const colorOff = widget.backgroundColorOff || '#cccccc';
            const borderColor = widget.borderColor || '#999999';
            html += `
            ${createColorProperty('Цвет ON', 'backgroundColorOn', colorOn)}
            ${createColorProperty('Цвет OFF', 'backgroundColorOff', colorOff)}
            ${createColorProperty('Цвет границы', 'borderColor', borderColor)}`;
        }

        // Параметры ввода данных
        html += createInputParametersSection(widget);

        // Параметры элементов управления
        if (type === 'toggle' || type === 'button' || type === 'slider') {
            html += createControlParametersSection(widget);
        }

        if (type === 'label') {
            html += `
            <div class="mb-2 mt-3"><strong>Текст</strong></div>
            ${createTextProperty('Текст', 'text', widget.text || 'Label')}`;
        }

        // Command target section (toggle -> set_bool, slider -> set_number only)
        html += this.renderCommandTargetSection(widget);
        html += this.renderCommandPresetSection(widget);
        if (!isBindableWidget) {
            this.container.innerHTML = html;
            this.attachWidgetPropertyListeners(widget);
            return;
        }

        // Параметры аппаратной привязки
        html += `
            <div class="mb-2 mt-3"><strong>Привязка устройства</strong></div>
            <div class="mb-1">
              <label class="form-label small">Устройство:</label>
              <select id="device-binding-select" class="form-control form-control-sm" style="max-height: 150px; overflow-y: auto;">
                <option value="">-- не привязано --</option>
        `;

        availableDevices.forEach(device => {
            const selected = bindingId === device.id ? 'selected' : '';
            html += `<option value="${device.id}" ${selected}>${device.name} (${device.type})</option>`;
        });

        const availableMetrics = bindingId ? this.getAvailableMetricsForDevice(bindingId, widget) : [];
        const selectedMetric = bindingMetric && availableMetrics.includes(bindingMetric)
            ? bindingMetric
            : '';

        html += `
              </select>
            </div>
            <div class="mb-1">
              <label class="form-label small">Метрика:</label>
              <select id="metric-binding-select" class="form-control form-control-sm" ${bindingId ? '' : 'disabled'}>
                <option value="">-- выберите метрику --</option>
        `;

        availableMetrics.forEach((metricKey) => {
            const selected = selectedMetric === metricKey ? 'selected' : '';
            html += `<option value="${metricKey}" ${selected}>${metricKey}</option>`;
        });

        html += `
              </select>
            </div>
        `;

        // Отрисовка метаданных привязанного устройства
        if (bindingId) {
            const device = availableDevices.find(d => d.id === bindingId);
            if (device) {
                html += `
            <div class="mt-2 p-2" style="background-color: #f8f9fa; border-radius: 4px; border-left: 3px solid #0d6efd;">
              <div class="small text-muted mb-1"><strong>Метаданные устройства:</strong></div>
              <div class="small">Тип: ${device.type || '-'}</div>
              <div class="small">Единица: ${device.unit || '-'}</div>
              <div class="small">Диапазон: ${device.min || '?'} - ${device.max || '?'}</div>
              <div class="small text-muted" style="margin-top: 4px;">Описание: ${device.description || '-'}</div>
              <div class="small text-muted">MQTT: ${device.mqttTopic || '-'}</div>
              <div class="small text-muted">Тип данных: ${device.dataType || '-'}</div>
            </div>
                `;
            }
        }

        this.container.innerHTML = html;
        this.attachWidgetPropertyListeners(widget);
    }

    /** Привязка обработчиков событий к полям ввода свойств. 
     * Вход: widget (Object). */
    attachWidgetPropertyListeners(widget) {
        const inputs = this.container.querySelectorAll('.widget-prop-input');

        // Базовая функция валидации и применения свойства
        const applyProp = (input, rawValue) => {
            const propName = input.getAttribute('data-prop');
            const inputType = input.getAttribute('type');

            // Исключение валидации для текстовых и цветовых свойств
            if (inputType === 'color' || inputType === 'text') {
                widget[propName] = rawValue;
            } else {
                // Валидация числовых значений
                const correctedValue = validateAndAutoCorrectValue(widget, propName, rawValue);
                if (correctedValue === null) {
                    // Откат при ошибке валидации
                    input.value = widget[propName];
                    return;
                }

                if (propName === 'x' || propName === 'y' || propName === 'width' || propName === 'height') {
                    if (this.onWidgetPositionOrSizeChange) {
                        this.onWidgetPositionOrSizeChange(widget, propName, correctedValue);
                    }
                    input.value = widget[propName]; // Значение может быть скорректировано контроллером
                } else {
                    widget[propName] = correctedValue;
                    input.value = correctedValue; // Синхронизация поля со скорректированным значением
                }

                // Ограничение текущего значения диапазоном ползунка
                if (widget.type === 'slider' && (propName === 'min' || propName === 'max' || propName === 'step')) {
                    const min = typeof widget.min === 'number' ? widget.min : 0;
                    const max = typeof widget.max === 'number' ? widget.max : min + 100;
                    let value = typeof widget.value === 'number' ? widget.value : (min + max) / 2;
                    if (value < min) value = min;
                    if (value > max) value = max;
                    widget.value = value;
                }

                // Автокоррекция границ и ограничение текущего значения для цифрового ввода
                if (widget.type === 'number-input') {
                    if (propName === 'min' && typeof widget.min === 'number') {
                        const step = widget.step || 1;
                        if (typeof widget.max !== 'number' || widget.min >= widget.max) {
                            const stepStr = String(step);
                            const stepDecimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0;
                            widget.max = Number((widget.min + step).toFixed(stepDecimals));
                            const maxInput = this.container.querySelector('.widget-prop-input[data-prop="max"]');
                            if (maxInput) maxInput.value = widget.max;
                        }
                    } else if (propName === 'max' && typeof widget.max === 'number') {
                        const step = widget.step || 1;
                        if (typeof widget.min !== 'number' || widget.max <= widget.min) {
                            const stepStr = String(step);
                            const stepDecimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0;
                            widget.min = Number((widget.max - step).toFixed(stepDecimals));
                            const minInput = this.container.querySelector('.widget-prop-input[data-prop="min"]');
                            if (minInput) minInput.value = widget.min;
                        }
                    }

                    if (propName === 'min' || propName === 'max' || propName === 'step') {
                        if (typeof widget._clampValue === 'function') {
                            widget.currentValue = widget._clampValue(widget.currentValue);
                        } else {
                            if (widget.currentValue < widget.min) widget.currentValue = widget.min;
                            if (widget.currentValue > widget.max) widget.currentValue = widget.max;
                        }
                        const currentValueInput = this.container.querySelector('.widget-prop-input[data-prop="currentValue"]');
                        if (currentValueInput) {
                            currentValueInput.value = widget.currentValue;
                        }
                    } else if (propName === 'currentValue') {
                        if (typeof widget._clampValue === 'function') {
                            widget.currentValue = widget._clampValue(widget.currentValue);
                            input.value = widget.currentValue;
                        }
                    }
                }
            }

            // Очередь перерисовки холста
            const layer = this.canvasManager ? this.canvasManager.getLayer() : null;
            if (layer) {
                widget.render(layer);
                if (this.onWidgetUpdated) this.onWidgetUpdated(widget);
                layer.batchDraw();
            }
        };

        inputs.forEach(input => {
            const inputType = input.getAttribute('type');

            if (inputType === 'color') {
                // Немедленное обновление при выборе цвета
                input.addEventListener('input', (e) => applyProp(input, e.target.value));
                // Фиксация значения при закрытии пикера
                input.addEventListener('change', (e) => applyProp(input, e.target.value));
            } else if (inputType === 'text') {
                // Обновление при вводе символов
                input.addEventListener('input', (e) => applyProp(input, e.target.value));
                input.addEventListener('change', (e) => applyProp(input, e.target.value));
            } else {
                // Фиксация числовых значений по завершению ввода
                input.addEventListener('change', (e) => applyProp(input, e.target.value));
            }
        });

        // Обработчик изменения аппаратной привязки
        const deviceSelect = this.container.querySelector('#device-binding-select');
        if (deviceSelect) {
            deviceSelect.addEventListener('change', (e) => {
                const nextDeviceId = e.target.value || null;
                const nextMetric = nextDeviceId
                    ? this.getAvailableMetricsForDevice(nextDeviceId, widget)[0] || null
                    : null;
                this.setWidgetBinding(widget, nextDeviceId, nextMetric);
                if (this.onBindingsChanged) this.onBindingsChanged();
                this.showPropertiesForWidget(widget);
            });
        }

        const metricSelect = this.container.querySelector('#metric-binding-select');
        if (metricSelect) {
            metricSelect.addEventListener('change', (e) => {
                this.setWidgetBinding(widget, widget.bindingId || null, e.target.value || null);
                if (this.onBindingsChanged) this.onBindingsChanged();
                this.showPropertiesForWidget(widget);
            });
        }

        // Command target select handler
        const commandTargetSelect = this.container.querySelector('#command-target-select');
        if (commandTargetSelect) {
            commandTargetSelect.addEventListener('change', (e) => {
                const selectedOption = this.getCommandOptionByValue(widget, e.target.value);
                if (!selectedOption) {
                    this.setCommandBinding(widget, null, null);
                    this.showPropertiesForWidget(widget);
                    return;
                }

                this.setCommandBinding(widget, selectedOption.deviceId, selectedOption.commandType);
                // Re-render to reflect saved state
                this.showPropertiesForWidget(widget);
            });
        }

        const commandPresetSelect = this.container.querySelector('#command-preset-value-select');
        if (commandPresetSelect) {
            commandPresetSelect.addEventListener('change', (e) => {
                this.applyCommandPresetValue(widget, e.target.value);
                this.showPropertiesForWidget(widget);
            });
        }

        const commandPresetInput = this.container.querySelector('#command-preset-value-input');
        if (commandPresetInput) {
            commandPresetInput.addEventListener('change', (e) => {
                const applied = this.applyCommandPresetValue(widget, e.target.value);
                if (!applied && Object.prototype.hasOwnProperty.call(widget, 'commandValue')) {
                    e.target.value = widget.commandValue;
                }
                this.showPropertiesForWidget(widget);
            });
        }
    }

    /** Синхронизация полей ввода с геометрией виджета. 
     * Вход: widget (Object). */
    refreshWidgetProperties(widget) {
        if (this.selectedWidget && this.selectedWidget === widget) {
            const xInput = this.container.querySelector('[data-prop="x"]');
            const yInput = this.container.querySelector('[data-prop="y"]');
            const wInput = this.container.querySelector('[data-prop="width"]');
            const hInput = this.container.querySelector('[data-prop="height"]');

            if (xInput) xInput.value = widget.x.toFixed(0);
            if (yInput) yInput.value = widget.y.toFixed(0);
            if (wInput) wInput.value = widget.width.toFixed(0);
            if (hInput) hInput.value = widget.height.toFixed(0);
        }
    }

    /** Отображение параметров точки соединения. 
     * Вход: point (Konva.Circle). */
    showPropertiesForPoint(point) {
        if (!this.container) return;

        this.selectedImage = null;
        this.selectedWidget = null;
        const meta = point.getAttr('cp-meta');
        this.container.innerHTML = '' +
            '<div class="mb-2"><strong>Точка соединения</strong></div>' +
            `<div class="small text-muted">ID: ${meta.id}</div>` +
            `<div class="small">imageId: ${meta.imageId || '-'}</div>` +
            `<div class="small">side: ${meta.side}</div>` +
            `<div class="small">offset: ${meta.offset.toFixed(2)}</div>` +
            `<div class="small">connectedTo: ${meta.connectedTo || '-'}</div>`;
    }

    /** Отображение параметров линии соединения. 
     * Вход: connection (Konva.Line). */
    showPropertiesForConnection(connection) {
        if (!this.container) return;

        this.selectedImage = null;
        this.selectedWidget = null;
        const meta = connection.getAttr('connection-meta');
        const fromMeta = meta.fromPin.getAttr('cp-meta');
        const toMeta = meta.toPin.getAttr('cp-meta');
        const segmentCount = meta.segments.length;

        let html = '' +
            '<div class="mb-2"><strong>Соединение</strong></div>' +
            `<div class="small text-muted">ID: ${meta.id}</div>` +
            `<div class="small">От: ${fromMeta.id}</div>` +
            `<div class="small">До: ${toMeta.id}</div>` +
            `<div class="small">Сегментов: ${segmentCount}</div>`;

        // Блок управления маршрутизацией
        html += '<div style="margin-top: 12px; padding-top: 12px; border-top: 1px solid #ddd;">' +
            '<div class="small" style="font-weight: 600; margin-bottom: 8px;">Управление разрывами</div>';

        const hints = [
            { icon: '⊞', text: 'DBL-CLICK на ручку → добавить разрыв' },
            { icon: '⊗', text: 'CTRL+DBL-CLICK на ручку → удалить разрыв' },
            { icon: '●', text: 'Синяя ручка → редактируемая' },
            { icon: '●', text: 'Серая ручка → концевая' }
        ];

        hints.forEach(hint => {
            html += `<div class="small text-muted" style="margin-bottom: 4px;">${hint.icon} ${hint.text}</div>`;
        });

        html += '</div>';

        this.container.innerHTML = html;
    }

    /** Отображение заглушки при отсутствии активного выделения. */
    showDefaultMessage() {
        if (!this.container) return;
        this.container.innerHTML = '<p class="text-muted">Выберите элемент для редактирования свойств</p>';
        this.selectedImage = null;
        this.selectedWidget = null;
    }

    /** Очистка панели свойств. */
    clear() {
        this.showDefaultMessage();
    }
}

export { PropertiesPanel };
