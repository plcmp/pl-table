import { css, html, PlElement, Template } from 'polylib';

import '@plcmp/pl-virtual-scroll';

import '@plcmp/pl-icon';
import '@plcmp/pl-iconset-default';
import '@plcmp/pl-data-tree';
import '@plcmp/pl-checkbox';

import { PlResizeableMixin, throttle, PlaceHolder } from '@plcmp/utils';
import dayjs from 'dayjs/esm/index.js';

import './pl-table-column.js';

function getNumberFormatOptions(format) {
    const match = format?.match(/^(?<signed>\+)?0(?:[,.](?=[0#])(?<required>0*)(?<optional>#*))?$/);

    if (!match) return {
        useGrouping: true,
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        signDisplay: 'auto'
    };

    const { signed, required = '', optional = '' } = match.groups;

    return {
        useGrouping: true,
        minimumFractionDigits: required.length,
        maximumFractionDigits: required.length + optional.length,
        signDisplay: signed ? 'exceptZero' : 'auto'
    };
}

// Intl.NumberFormat construction is expensive (~50× slower than .format());
// cache by format mask so virtualized re-renders do not recreate it per cell.
/** @type {Map<string, Intl.NumberFormat>} */
const numberFormatters = new Map();

function getNumberFormatter(format) {
    const key = format ?? '';
    let formatter = numberFormatters.get(key);
    if (!formatter) {
        formatter = new Intl.NumberFormat('ru-RU', getNumberFormatOptions(format));
        numberFormatters.set(key, formatter);
    }
    return formatter;
}

export class PlTable extends PlResizeableMixin(PlElement) {
    static kindFormatters = {
        date(value, { format }) {
            if (!value) return;
            return dayjs(value).format(format || 'DD.MM.YYYY');
        },
        number(value, { format }) {
            if (!Number.isFinite(value)) return '';
            return getNumberFormatter(format).format(value);
        }
    };

    static registerKind(name, formatter, replace = false) {
        if (this.kindFormatters[name] && !replace) {
            throw new Error(`pl-table: kind "${name}" is already registered`);
        }
        this.kindFormatters[name] = formatter;
    }

    containerResizeObserver = null;
    mutationObserver = null;
    headerResizeObserver = null;

    static properties = {
        data: { type: Array, value: () => [], observer: '_dataObserver' },
        selected: { type: Object, value: null, observer: '_selectedObserver' },
        tree: { type: Boolean, observer: '_treeModeChange' },
        treeColumn: { type: Number, value: 0 },
        _vdata: { type: Array, value: () => [] },
        _columns: { type: Array, value: () => [] },
        _columnOrder: { type: Array, value: () => [] },
        keyField: { type: String },
        pkeyField: { type: String },
        hasChildField: { type: String, value: '_haschildren' },
        multiSelect: { type: Boolean, value: false },
        multiSelectColumn: { type: Number, value: 0 },
        /** Checkbox state from row._selected (external pl-selectlist-manager), no in-table tree selection logic. */
        externalSelect: { type: Boolean, value: false },
        selectedList: { type: Array, value: () => [] },
        getRowPartName: { type: Function, value: () => { } },
        getCellPartName: { type: Function, value: () => { } },
        variableRowHeight: { type: Boolean, value: false, observer: '_variableRowHeightObserver' },
        growing: { type: Boolean, value: false, reflectToAttribute: true },
        customRowTemplate: { type: Object, observer: '_customRowTemplateObserver' },
        refreshing: { type: Boolean, value: false, observer: '_observeRefreshing' },
        skeletonHeight: { type: String, observer: '_skeletonHeightObserver' },
        columnReorder: { type: Boolean, value: false, observer: '_observeColumnReorder' },
        _dummy10: { type: Array, value: () => Array.from({ length: 15 }, () => ({})) }
    };

    static css = css`
        :host {
            width: 100%;
            height: 100%;
            border: 1px solid var(--pl-grey-light);
            border-radius: var(--pl-border-radius);
            display: flex;
            flex-direction: column;
            position: relative;
            box-sizing: border-box;
            background-color: var(--pl-background-color);
        }

        #container {
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            overflow: auto;
            position:relative;
            contain: var(--pl-table-contain, size);
        }

        /* growing: без contain:size контент задаёт высоту; overflow уже auto (H-scroll). */
        :host([growing]) #container {
            contain: none;
        }

        #headerContainer{
            display: flex;
            width: 100%;
            position: sticky;
            z-index: 2;
            top: 0;
        }

        #footerContainer {
            display: var(--pl-footer-display, none);
            height: var(--pl-base-size);
            width: 100%;
            background-color: var(--pl-grey-lightest);
            z-index: 2;
            bottom: 0;
            position: sticky;
            flex-shrink: 0;
        }

        #header{
            display: grid;
            background-color: var(--pl-grey-lightest);
            border-bottom: 1px solid var(--pl-grey-light);
            flex: 1;
        }

        #footer{
            display: var(--pl-table-header-display, flex);
            background-color: var(--pl-grey-lightest);
            border-top: 1px solid var(--pl-grey-light);
            flex: 1;
        }

        .header-el-container {
            display: flex;
            flex-direction: column;
            gap: var(--pl-space-sm);
            justify-content: space-between;
            text-align: start;
            width: 100%;
            height: 100%;
        }

        .header-text-container {
            display: flex;
            gap: var(--pl-space-sm);
            justify-content: space-between;
            text-align: start;
            width: 100%;
            height: 100%;
        }

        .header-text {
            display: flex;
            white-space: normal;
            word-wrap: normal;
            overflow: hidden;
            text-overflow: ellipsis;
            width: 100%;
            height: 100%;
        }

        .cell.headerEl {
            height: 100%;
            white-space: normal;
            min-height: var(--pl-base-size);
            justify-content: flex-start;
            text-align: left;
            align-items: flex-start;
            padding: var(--pl-space-sm);
            color: var(--text-secondary-black);
            display: flex;
            flex-direction: column;
            gap: var(--pl-space-sm);
            overflow: initial;
        }

        .cell.headerEl.group {
            align-items: center;
            justify-content: center;
        }

        .footerEl {
            display: flex;
            align-items: center;
            height: 100%;
            box-sizing: border-box;
            font: var(--pl-header-font);
            color: var(--pl-header-color);
            padding: var(--pl-space-sm);
        }

        .footerCell{
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .headerEl[fixed], 
        .footerEl[fixed] {
            position: sticky;
            z-index: 3;
            background-color: inherit;
        }

        .column-resizer {
            height: 100%;
            inset-inline-end: 0;
            inset-block-start: 0;
            position: absolute;
            width: 4px;
            padding: 0 !important;
        }

        .column-resizer:hover  {
            cursor: ew-resize;
            border-inline-end: 2px solid var(--pl-primary-base);
        }

        .headerEl[action],
        .footerEl[action] {
            position: var(--pl-action-column-position, absolute);
            background-color: var(--pl-grey-lightest);
            border-inline-start: 1px solid var(--pl-grey-light);
            border-inline-end: 1px solid transparent;
            z-index: 3;
        }

        .headerEl:nth-last-child(1 of :not([action])) {
            border-inline-end: 1px solid transparent;
        }
        
        .headerEl[hidden], .footerEl[hidden] {
            display: none;
        }

        #rowsContainer {
            flex: 1 0 auto;
            width: 100%;
            position: relative;
            display: flex;
            flex-direction: column;
        }

        .row {
            display: flex;
            flex-direction: row;
            border-bottom: 1px solid var(--pl-grey-light);
            background-color: var(--pl-background-color);
            color: var(--pl-text-color);
            width: 100%;
            box-sizing: border-box;
            position: relative;
        }

        .cell:nth-last-child(1 of :not([action])) {
            border-inline-end: 1px solid transparent;
        }

        .headerEl:nth-last-child(1 of [fixed]),
        .footerEl:nth-last-child(1 of [fixed]),
        .cell:nth-last-child(1 of [fixed]) {
            border-inline-end: 2px solid var(--pl-grey-base);
        }

        .headerEl:nth-child(1 of [action]),
        .footerEl:nth-child(1 of [action]),
        .cell:nth-child(1 of [action]) {
            border-inline-start: 2px solid var(--pl-grey-base);
        }

        .cell {
            padding: var(--pl-space-xs) var(--pl-space-sm);
            display: flex;
            align-items: var(--pl-table-cell-align-items, center);
            background-color: inherit;
            box-sizing: border-box;
            border-inline-end: 1px solid var(--pl-grey-light);
            height: var(--pl-table-cell-height, var(--pl-base-size));
            white-space: var(--pl-table-cell-white-space, nowrap);
            position: relative;
            font-size: var(--text-medium-size);
            line-height: var(--text-medium-heigth);
            overflow: hidden;
        }

        .cell-content {
            width: 100%;
            box-sizing: border-box;
        }

        .cell-content:empty{
            display: none;
        }

        .cell * {
            word-wrap: break-word;
            text-overflow: ellipsis;
            overflow: hidden;
        }

        .cell.headerEl *:not(.header-text){
            overflow: initial;
        }

        .row[loading] {
            cursor: wait;
        }
        
        .row[loading] .cell {
            background: var(--background-color);
            pointer-events: none;
            min-height: var(--pl-skeleton-height, 28px);
            padding: 0;
        }

        .row[loading] .cell::after {
            width: calc(100% - 16px);
            height: calc(var(--pl-skeleton-height, 44px) - 16px);
            margin: 8px 8px;
            display: flex;
            content:'';
            border-radius: var(--pl-border-radius);
            background: var(--pl-grey-light);
            animation: skeleton 1s ease-in-out forwards infinite;
            animation-direction: alternate;
        }

        .row[loading] .cell * {
            display: none;
        }

        @keyframes skeleton {
            0% {
                opacity: 0.2;
                transform: scale(0.98);
            }
            85%, 100% {
                opacity: 0.8;
                transform: scale(1);
            }
        }

        .cell[fixed] {
            position: sticky;
            z-index:1;
        }

        .cell[action] {
            position: var(--pl-action-column-position, absolute);
            border-inline-start: 1px solid var(--pl-grey-light);
            border-inline-end: 1px solid transparent;
            z-index:1;
            min-height: 100%;
        }

        .cell[hidden] {
            display: none;
        }

        .row:not([loading]):hover, 
        .row:not([loading]):hover .cell,
        .row[active], 
        .row[active] .cell{
            background-color: var(--pl-primary-lightest);
            color: var(--pl-text-color);
        }

        .row[active]{
            z-index: 1;
        }

        .top-toolbar ::slotted(*) {
            width: 100%;
            padding: var(--pl-space-sm);
            box-sizing: border-box;
            border-bottom: 1px solid var(--pl-grey-light);
        }

        .bottom-toolbar ::slotted(*) {
            border-top: 1px solid var(--pl-grey-light);
            width: 100%;
            padding: var(--pl-space-sm);
            box-sizing: border-box;
        }

        .multi-checkbox {
            height: var(--pl-base-size);
            min-width: var(--pl-base-size);
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        .column-sort {
            cursor: pointer;
            color: var(--pl-grey-dark);
            margin-inline-end: 4px;
        }

        .skeleton-container {
            display: none;
            flex-direction: column;
        }

        #container.loading .skeleton-container {
            display: flex;
        }

        #container.loading .row .cell > * {
            opacity: 0;
        }

        #container:not(.loading) pl-virtual-scroll {
            display: block;
        }

        .skeleton-container .cell {
            padding: 0;
            min-height: var(--pl-skeleton-height, 28px);  
        }

        .skeleton-container .cell-content {
            width: calc(100% - 16px);
            height: calc(var(--pl-skeleton-height, 44px) - 16px);
            margin: 8px 8px;
            display: block;
            border-radius: var(--pl-border-radius);
            background: var(--pl-grey-light);
            animation: skeleton 1s ease-in-out forwards infinite;
            animation-direction: alternate;
        }
    `;

    static checkboxCellTemplate = html`
        <pl-checkbox class="multi-checkbox " checked="[[_itemSelected(row, selectedList)]]" on-click="[[_onSelect]]"></pl-checkbox>`;

    static checkboxCellExternalTemplate = html`
        <pl-checkbox class="multi-checkbox" checked="[[row._selected]]" on-click="[[_onSelect]]"></pl-checkbox>`;

    static treeFirstCellTemplate = html`
        <pl-icon-button style$="[[_getRowMargin(row, column.index)]]" variant="link" iconset="pl-default" icon="[[_getTreeIcon(row)]]" on-click="[[_onTreeNodeClick]]"></pl-icon-button>`;

    static treeFirstCheckboxCellTemplate = html`
        <pl-icon-button style$="[[_getRowMargin(row, column.index)]]" variant="link" iconset="pl-default" icon="[[_getTreeIcon(row)]]" on-click="[[_onTreeNodeClick]]"></pl-icon-button>
        <pl-checkbox class="multi-checkbox" checked="[[_itemSelected(row, selectedList)]]" on-click="[[_onSelect]]"></pl-checkbox>`;

    static treeFirstCheckboxCellExternalTemplate = html`
        <pl-icon-button style$="[[_getRowMargin(row, column.index)]]" variant="link" iconset="pl-default" icon="[[_getTreeIcon(row)]]" on-click="[[_onTreeNodeClick]]"></pl-icon-button>
        <pl-checkbox class="multi-checkbox" checked="[[row._selected]]" on-click="[[_onSelect]]"></pl-checkbox>`;

    static template = html`
        <style id="columnSizes"></style>
        <div class="top-toolbar">
            <slot name="top-toolbar"></slot>
        </div>
        <div id="container">
            <div id="headerContainer">
                <div id="header">
                    <div d:repeat="[[_headerColumns(_columns, _columnOrder)]]" d:as="column" fixed$=[[column.fixed]] action$="[[column.action]]" class$="[[_getCellClass(column, 'headerEl')]]">
                        <div class="header-el-container">
                            <div class="header-text-container">
                                <div class="header-text" style$="[[_getHeaderStyle(column)]]">
                                    [[column.header]]
                                    [[column.headerTemplate]]
                                </div>
                                <div hidden$="[[!column.sortable]]" class="column-sort" on-click="[[_onSortClick]]">
                                    <pl-icon iconset="pl-grid-icons" size="16" icon="[[_getSortIcon(column)]]"></pl-icon>
                                </div>
                            </div>
                        [[column.filterTemplate]]
                        </div>
                        <div hidden$="[[_isResizable(column._isHeaderColumn, column.resizable)]]" class="column-resizer" on-mousedown="[[onResize]]"></div>
                    </div>
                </div>
            </div>
            <div id="rowsContainer" part="rows">
                <div class="skeleton-container">
                    <div class="row" d:repeat="[[_dummy10]]">
                        <template d:repeat="[[_filterCols(_columns, _columnOrder)]]" d:as="column">
                            <div class$="[[_getCellClass(column, 'cell')]]" fixed$="[[column.fixed]]" action$="[[column.action]]">
                                <div class="cell-content"></div>
                            </div>
                        </template>
                    </div>
                </div>
                <pl-virtual-scroll canvas="[[$.rowsContainer]]" items="{{_vdata}}" as="row" id="scroller" variable-row-height=[[variableRowHeight]]>
                    <template id="tplRow">
                        <div part$="[[_getRowParts(row)]]" class="row" loading$="[[_rowLoading(row, refreshing)]]" active$="[[_isRowActive(row, selected, selectedList, multiSelect)]]" on-click="[[_onRowClick]]" on-dblclick="[[_onRowDblClick]]" on-contextmenu="[[_onRowContextMenu]]">
                            <template d:repeat="[[_filterCols(_columns, _columnOrder)]]" d:as="column">
                                <div part$="[[_getCellParts(row, column)]]" class$="[[_getCellClass(column, 'cell')]]" 
                                     fixed$="[[column.fixed]]" 
                                     action$="[[column.action]]"
                                     on-mouseenter="[[onCellMouseEnter]]">
                                    [[getTemplateForCell(tree, multiSelect, externalSelect, column.index)]]
                                    [[column.cellTemplate]]
                                    <span class="column-resizer" hidden$="[[!column.resizable]]" on-mousedown="[[onResize]]"></span>
                                </div>
                            </template>
                        </div>
                    </template>
                </pl-virtual-scroll>
            </div>
            <div id="footerContainer">
                <div id="footer">
                    <div d:repeat="[[_filterCols(_columns, _columnOrder)]]" d:as="column" class="footerEl" fixed$=[[column.fixed]] action$="[[column.action]]" class$="[[_getCellClass(column, 'footerEl')]]">
                        <div class="footerCell">
                            [[column.footerTemplate]]
                        </div>
                    </div>
                </div>
            </div>
        </div>
        <div class="bottom-toolbar">
            <slot name="bottom-toolbar"></slot>
        </div>
        <pl-data-tree bypass="[[!tree]]" key-field="[[keyField]]" pkey-field="[[pkeyField]]" has-child-field="[[hasChildField]]" in="{{data}}" out="{{_vdata}}"></pl-data-tree>
    `;

    connectedCallback() {
        super.connectedCallback();

        this.scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

        this.addEventListener('column-attribute-change', this.onColumnAttributeChange);
        const styleComment = Array.from(this.childNodes)
            .find(node => node.nodeType === Node.COMMENT_NODE && node._tpl && node._tpl.tpl.matches('[is="extra styles"]'));

        if (styleComment) this.shadowRoot.append(styleComment._tpl.tpl.content.cloneNode(true));

        this.headerResizeObserver = new ResizeObserver(throttle((entries) => {
            const headerWidth = entries[0].contentRect.width;
            if (headerWidth === 0) return;

            if (this.$.container.offsetWidth > headerWidth) {
                this.$.rowsContainer.style.width = '100%';
            } else {
                this.$.rowsContainer.style.width = headerWidth + 'px';
            }
            // Action sticky/absolute depends on container vs declared widths;
            // header size changes on browser resize and hidden -> shown.
            this.reactToResize();
        }, 5));

        this.headerResizeObserver.observe(this.$.header);

        this.containerResizeObserver = new ResizeObserver(throttle(() => {
            this.$.scroller.render();
        }, 5));

        this.containerResizeObserver.observe(this.$.rowsContainer);

        this.mutationObserver = new MutationObserver(throttle(() => {
            this._init();
        }, 15));

        this.mutationObserver.observe(this, {
            attributes: true,
            attributeFilter: ['tree-column', 'multi-select-column'],
            childList: true,
            subtree: true
        });

        // let nested column components upgrade, then call _init method
        setTimeout(() => {
            if (this.data?.control) {
                this._treeModeChange();
            }
            this._init();
            if (this.columnReorder) void this._ensureColumnReorder();
        }, 0);
    }

    disconnectedCallback() {
        this._columnReorderCtl?.detach();
        this._columnReorderCtl = undefined;
        this.containerResizeObserver?.unobserve(this.$.rowsContainer);
        this.mutationObserver?.disconnect();
        this.headerResizeObserver?.disconnect();
        super.disconnectedCallback();
    }

    _isResizable(group, resizable) {
        return group || !resizable;
    }

    _variableRowHeightObserver(val) {
        if (val) {
            this.$.container.style.setProperty('--pl-table-cell-height', 'auto');
            this.$.container.style.setProperty('--pl-table-cell-white-space', 'normal');
            this.$.container.style.setProperty('--pl-table-cell-align-items', 'center');
            this.$.container.style.setProperty('--pl-skeleton-height', this.skeletonHeight || '28px');
            this.$.scroller.render();
        }
    }

    _skeletonHeightObserver(val) {
        this.$.container.style.setProperty('--pl-skeleton-height', val);
        this.$.scroller.render();
    }

    _getTooltipText(row, column) {
        if (row) {
            if (column.tooltipField && column.tooltipField !== '') {
                return this.getByPath(row, column.tooltipField);
            } else {
                return this._getValue(row, column.field, column.kind, column.format) ?? '';
            }
        }
    }

    _getValue(row, field, kind, format) {
        if (row) {
            const value = this.getByPath(row, field);
            const formatter = PlTable.kindFormatters[kind];
            return formatter ? formatter(value, { row, field, format }) : value;
        }
    }

    _getSortIcon(column) {
        let icon = 'sort';
        switch (column.sort) {
            case 'asc': {
                icon = 'sort-asc';
                break;
            }
            case 'desc': {
                icon = 'sort-desc';
                break;
            }
        }

        return icon;
    }

    _onSortClick(event) {
        let sort = '';
        if (!event.model.column.sort) {
            sort = 'asc';
        } else if (event.model.column.sort === 'asc') {
            sort = 'desc';
        }

        this.set(`_columns.${event.model.column.index}.sort`, sort);
        this._changeColumnSort(event.model.column, sort);
    }

    getByPath(object, path, delimiter = '.') {
        if (path === undefined) return '';
        path = path.split(delimiter);
        let i;
        for (i = 0; i < path.length - 1; i++) {
            if (!object[path[i]]) {
                return;
            }
            object = object[path[i]];
        }
        return object[path[i]];
    }

    onResize(event) {
        const columnIdx = event.model.column.index;
        let width = event.model.column.width;
        const minWidth = event.model.column.minWidth;
        if (!width) width = this.root.querySelector(`.headerEl.column-${columnIdx}`).offsetWidth;
        const _resizeBase = { baseSize: parseInt(width), baseMoveOffset: event.screenX };
        event.preventDefault();
        const moveHandler = throttle((event) => {
            width = Math.max(minWidth, _resizeBase.baseSize + (event.screenX - _resizeBase.baseMoveOffset));
            this._changeColumnWidth(this._columns[columnIdx], width);
            this.reactToResize();
        }, 20);

        const removeHandlers = () => {
            document.removeEventListener('mousemove', moveHandler);
            document.removeEventListener('mouseup', upHandler);
        };
        const upHandler = () => {
            removeHandlers();
            this._notifyColumnLayoutChanged();
        };
        document.addEventListener('mousemove', moveHandler);
        document.addEventListener('mouseup', upHandler);
    }

    _dataObserver(_data, _old, mut) {
        if (mut.path === 'data.control.refreshing') {
            this.refreshing = _data.control.refreshing;
        }

        if (mut.action === 'splice' && mut.path === 'data') {
            if (mut?.deleted?.includes(this.selected)) {
                this.selected = null;
            }
        }

        if (mut.path !== 'data' && this.selected) {
            const m = mut.path.match(/^data\.(\d*)/);
            if (m[1] === this.data.indexOf(this.selected)) {
                this.forwardNotify(mut, `data.${m[1]}`, 'selected');
            }
        }
    }

    _observeRefreshing(refreshing) {
        if (refreshing) {
            if (!this._vdata || this._vdata.length === 0) this.$.container.classList.add('loading');
        } else {
            this.$.container.classList.remove('loading');
            this.$.scroller.render();
        }
    }

    _rowLoading(row, refreshing) {
        return refreshing || row instanceof PlaceHolder;
    }

    _getHeaderStyle(col) {
        const style = [];
        switch (col.headerAlign) {
            case 'end':
            case 'flex-end':
            case 'right': {
                style.push('text-align: end');
                style.push('justify-content: end');
                break;
            }

            case 'start':
            case 'flex-start':
            case 'left': {
                style.push('text-align: start');
                style.push('justify-content: start');
                break;
            }

            case 'center': {
                style.push('text-align: center');
                style.push('justify-content: center');
                break;
            }
        }

        return style.join(';');
    }

    _getCellClass(col, el) {
        if (el === 'headerEl') {
            return el + ' ' + col.class + ' cell' + (col._isHeaderColumn ? ' group' : '');
        }

        return el + ' ' + col.class;
    }

    onColumnAttributeChange(event) {
        const { index, attribute, value, init } = event.detail;
        if (this._columns[index]) {
            if (attribute === 'sort') {
                this._changeColumnSort(this._columns[index], value, init);
            }
            if (attribute === 'width') {
                this._changeColumnWidth(this._columns[index], value, init);
                this.reactToResize();
            }
            if (attribute === 'hidden') {
                this.set(`_columns.${index}.hidden`, value);
                this.reactToResize();
            }
        }
    }

    _getRowParts(row) {
        const rowNames = this.getRowPartName?.(row) || '';
        return ('row ' + rowNames).trim();
    }

    _getCellParts(row, column) {
        const cellNames = this.getCellPartName?.(row, column) || '';
        return ('cell ' + cellNames).trim();
    }

    reactToResize() {
        if (this._columns.length === 0) {
            return;
        }
        const colStyles = {};
        const realColumns = this._filterCols(this._columns, this._columnOrder);
        const headerColumns = this._headerColumns(this._columns, this._columnOrder);
        const maxRows = Math.max(...headerColumns.map(o => o.node._row), 0);
        const columns = realColumns.map((column) => {
            if (column.width) {
                return column.width + 'px';
            } else {
                return '1fr';
            }
        }).join(' ');

        headerColumns.forEach((el) => {
            const style = [];

            if (el.width) {
                style.push(`width: ${el.width}px`);
                style.push(el.minWidth < el.width ? `min-width: ${el.minWidth}px` : `min-width: ${el.width}px`);
            } else {
                style.push(`flex: 1`);
                style.push(`min-width: ${el.minWidth}px`);
            }

            style.push(`justify-content: ${el.justify}`);
            switch (el.justify) {
                case 'end':
                case 'flex-end':
                case 'right': {
                    style.push('text-align: end');
                    break;
                }

                case 'start':
                case 'flex-start':
                case 'left': {
                    style.push('text-align: start');
                    break;
                }

                case 'center': {
                    style.push('text-align: center');
                    break;
                }
            }

            if (el.fixed) {
                const visualIndex = realColumns.findIndex(column => column.index === el.index);
                const left = realColumns
                    .slice(0, Math.max(visualIndex, 0))
                    .map(column => column.width || column.node.offsetWidth)
                    .reduce((sum, width) => sum + width, 0);
                style.push(`left: ${left}px`);
            }

            if (el.action) {
                const visualIndex = realColumns.findIndex(column => column.index === el.index);
                const right = realColumns
                    .slice(visualIndex + 1)
                    .map(column => column.width || column.node.offsetWidth)
                    .reduce((sum, width) => sum + width, 0);
                style.push(`right: ${right}px`);
            }

            colStyles['.' + el.class] = style.join(';');
            colStyles['.headerEl.' + el.class] = el._isHeaderColumn
                ? `grid-area: ${el.class}; border-bottom: 1px solid var(--pl-grey-light)`
                : `grid-area: ${el.class}`;
        });

        let classes = ``;
        for (const cls in colStyles) {
            classes += cls + `{
                ${colStyles[cls]}
            }  `;
        }

        const matrix = Array.from({ length: maxRows }, () => Array(realColumns.length).fill(null));
        for (let i = maxRows - 1; i !== -1; i--) {
            for (let j = 0; j < realColumns.length; j++) {
                if (matrix[i + 1] === undefined) {
                    const childCol = this._columns.find(x => x.index === realColumns[j].index);
                    matrix[i][j] = { class: childCol.class, parentIndex: childCol.node._parentIndex };
                } else {
                    const el = this._columns.find(x => x.index === matrix[i + 1][j].parentIndex && x.node._row === i + 1);
                    if (el) {
                        matrix[i][j] = { class: el.class, parentIndex: el.node._parentIndex };
                    } else {
                        matrix[i][j] = { class: matrix[i + 1][j].class, parentIndex: matrix[i + 1][j].parentIndex };
                    }
                }
            }
        }
        const joined = matrix.map(x => x.map(y => y.class).join(' '));
        let areas = '';
        joined.forEach((el) => {
            areas += `"${el}"`;
        });

        classes += `#header {
            grid-template-columns: ${columns};    
            grid-template-rows: repeat(${maxRows}, auto);
            grid-template-areas: ${areas};
        }`;

        this.$.columnSizes.textContent = classes;

        setTimeout(() => {
            // Required to render the grid in tabs that start out hidden
            this.$.scroller.render();
            // Compare container to declared column widths, not measured offsetWidths:
            // action without width is flex:1 and grows to fill, so scrollWidth == sum(offsetWidth)
            // and the old check could never leave sticky after a narrow -> wide resize.
            const declared = realColumns
                .filter((col) => {
                    const parent = this._columns.find((x) => x.index === col.node._parentIndex);
                    return !((col.node.hidden && col._hidden) || parent?._hidden);
                })
                .reduce((sum, col) => sum + (col.width || col.minWidth || 50), 0);
            const position = this.$.container.clientWidth > declared ? 'absolute' : 'sticky';
            this.$.container.style.setProperty('--pl-action-column-position', position);
        }, 0);
    }

    _init() {
        const columnsNodes = Array.from(this.querySelectorAll('pl-table-column'));
        const row = 1;
        const cols = columnsNodes.map((column, index) => {
            const info = {
                kind: column.kind,
                header: column.header,
                field: column.field,
                columnId: column.columnId,
                justify: column.hasAttribute('justify')
                    ? (column.justify || 'left')
                    : (column.align || column.justify || 'left'),
                headerAlign: column.headerAlign,
                width: column.width ? parseInt(column.width) : null,
                minWidth: column.minWidth ? parseInt(column.minWidth) : 50,
                resizable: column.resizable,
                reorderable: column.reorderable !== false,
                fixed: column.fixed || false,
                action: column.action || false,
                index,
                sortable: column.sortable,
                sort: column.sort,
                cellTemplate: column._cellTemplate,
                headerTemplate: column._headerTemplate,
                filterTemplate: column._filterTemplate,
                footerTemplate: column._footerTemplate,
                tooltipField: column.tooltipField,
                _isHeaderColumn: false,
                hidden: Boolean(column.hidden),
                node: column
            };

            if (column.sort) {
                this._changeColumnSort(column, column.sort, true);
            }

            info.class = 'column-' + index;

            column._index = info.index;
            column._row = column._row || row;

            const childColumns = Array.from(column.querySelectorAll(':scope > pl-table-column'));
            if (childColumns.length > 0) {
                info._isHeaderColumn = true;
                childColumns.forEach((el) => {
                    el._parentIndex = info.node._index;
                    el._row = info.node._row + 1;
                });
            }
            return info;
        });

        const leafColumns = cols.filter(col => !col._isHeaderColumn);
        const treeColumns = leafColumns.filter(col => col.node.treeColumn === true);
        const multiSelectColumns = leafColumns.filter(col => col.node.multiSelectColumn === true);
        const treeColumnFallback = this.hasAttribute('tree-column') ? Number(this.getAttribute('tree-column')) : 0;
        const multiSelectColumnFallback = this.hasAttribute('multi-select-column') ? Number(this.getAttribute('multi-select-column')) : 0;

        if (treeColumns.length > 1) {
            console.warn('Several pl-table-column elements have the tree-column attribute. The first one will be used.');
        }
        if (multiSelectColumns.length > 1) {
            console.warn('Several pl-table-column elements have the multi-select-column attribute. The first one will be used.');
        }

        this.treeColumn = treeColumns[0]?.index ?? treeColumnFallback;
        this.multiSelectColumn = multiSelectColumns[0]?.index ?? multiSelectColumnFallback;

        if (cols.some(col => col.footerTemplate)) {
            this.$.container.style.setProperty('--pl-footer-display', 'flex');
        }

        this._columns = cols;
        this._columnOrder = this._mergeColumnOrder(this._leafKeysInDom(), this._columnOrder);
        requestAnimationFrame(() => {
            this.reactToResize();
        });
    }

    /** column-id, else field. */
    _columnKey(column) {
        return column.node?.columnId || column.columnId || column.field || undefined;
    }

    _leafKeysInDom() {
        const keys = [];
        const seen = new Set();
        for (const column of this._columns) {
            if (column._isHeaderColumn) continue;
            const key = this._columnKey(column);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            keys.push(key);
        }
        return keys;
    }

    /**
     * Keep relative order of keys from `saved`; insert the rest in their DOM positions.
     * Called only when columns or layout change — not on every render.
     */
    _mergeColumnOrder(domKeys, saved = []) {
        const pos = new Map(domKeys.map((key, index) => [key, index]));
        const result = [];
        const seen = new Set();
        for (const key of saved) {
            if (!pos.has(key) || seen.has(key)) continue;
            seen.add(key);
            result.push(key);
        }
        for (const key of domKeys) {
            if (seen.has(key)) continue;
            const at = result.findIndex(item => pos.get(item) > pos.get(key));
            result.splice(at < 0 ? result.length : at, 0, key);
        }
        return result;
    }

    /** Hidden if self/ancestor is hidden, or group has no visible leaves. */
    _isEffectivelyHidden(column) {
        let current = column;
        while (current) {
            if (current.hidden) return true;
            const parentIndex = current.node?._parentIndex;
            if (parentIndex == null) break;
            current = this._columns.find(entry => entry.index === parentIndex);
        }
        if (!column._isHeaderColumn) return false;
        return !this._columns.some(leaf =>
            !leaf._isHeaderColumn && !leaf.hidden && column.node.contains(leaf.node)
        );
    }

    /** Visual order from `_columnOrder` ranks (no merge). `order` keeps bindings reactive. */
    _ordered(columns, { leaves = false, visible = false } = {}, order = this._columnOrder) {
        const rank = new Map((order || []).map((key, index) => [key, index]));
        const leafRank = (column) => {
            const key = this._columnKey(column);
            return key != null && rank.has(key) ? rank.get(key) : 1e6 + column.index;
        };
        const rankOf = (column) => {
            if (!column._isHeaderColumn) return leafRank(column);
            let minimum = Infinity;
            for (const leaf of this._columns) {
                if (leaf._isHeaderColumn || !column.node.contains(leaf.node)) continue;
                minimum = Math.min(minimum, leafRank(leaf));
            }
            return minimum;
        };
        const zone = column => (column.action ? 2 : column.fixed ? 0 : 1);
        return columns
            .filter(column => (!leaves || !column._isHeaderColumn) && (!visible || !this._isEffectivelyHidden(column)))
            .sort((left, right) => zone(left) - zone(right) || rankOf(left) - rankOf(right) || left.index - right.index);
    }

    _filterCols(cols, order) {
        return this._ordered(cols, { leaves: true, visible: true }, order);
    }

    _headerColumns(cols, order) {
        return this._ordered(cols, { visible: true }, order);
    }

    _notifyColumnLayoutChanged() {
        this.dispatchEvent(new CustomEvent('column-layout-changed', {
            detail: { layout: this.getColumnLayout() },
            bubbles: true,
            composed: true
        }));
    }

    getColumnLayout() {
        const boundHidden = this._hiddenBoundNodes();
        return this._ordered(this._columns, { leaves: true })
            .map((column) => {
                const columnId = this._columnKey(column);
                if (!columnId) return;
                const entry = { columnId, fixed: Boolean(column.fixed) };
                // Form-bound visibility (isDetalization, …) is not part of the user profile.
                if (!boundHidden.has(column.node)) entry.hidden = Boolean(column.hidden);
                if (column.width) entry.width = column.width;
                return entry;
            })
            .filter(Boolean);
    }

    /** pl-table-column nodes whose `hidden` is bound from the host form (e.g. isDetalization). */
    _hiddenBoundNodes() {
        const nodes = new Set();
        const visit = (templateInstance) => {
            if (!templateInstance) return;
            for (const bind of templateInstance.binds || []) {
                if (bind.type === 'prop' && bind.name === 'hidden' && bind.node?.localName === 'pl-table-column') {
                    nodes.add(bind.node);
                }
            }
            for (const nested of templateInstance.nti || []) visit(nested);
        };
        visit(this.getRootNode()?.host?._ti);
        return nodes;
    }

    setColumnLayout(layout) {
        if (!Array.isArray(layout) || this._columns.length === 0) return;
        // Profile must not override form-driven visibility (detalization toggles, etc.).
        // d:repeat group binds are not always listed on host._ti — keep all header hiddens too.
        const boundHidden = this._hiddenBoundNodes();
        const retainedHidden = new Map();
        for (const column of this._columns) {
            if (boundHidden.has(column.node) || column._isHeaderColumn) {
                retainedHidden.set(column.node, Boolean(column.node.hidden));
            }
        }
        const byKey = new Map();
        for (const column of this._columns) {
            if (column._isHeaderColumn) continue;
            const key = this._columnKey(column);
            if (key && !byKey.has(key)) byKey.set(key, column);
        }
        const known = new Set();
        const savedOrder = [];
        for (const item of layout) {
            const key = item?.columnId || item?.name;
            const column = key && byKey.get(key);
            if (!column || known.has(key)) continue;
            known.add(key);
            savedOrder.push(key);
            if ('hidden' in item && !boundHidden.has(column.node)) {
                column.node.hidden = Boolean(item.hidden);
            }
            if ('fixed' in item) column.node.fixed = Boolean(item.fixed);
            if (item.width) column.node.width = item.width;
        }
        for (const [key, column] of byKey) {
            if (!known.has(key) && !boundHidden.has(column.node)) {
                column.node.hidden = false;
            }
        }
        for (const [node, hidden] of retainedHidden) {
            node.hidden = hidden;
        }
        for (const column of this._columns) {
            if (column._isHeaderColumn) {
                const kids = [...byKey.values()].filter(leaf => column.node.contains(leaf.node));
                if (kids.length) column.node.fixed = kids.every(leaf => leaf.node.fixed);
            }
            column.hidden = Boolean(column.node.hidden);
            column.fixed = Boolean(column.node.fixed);
            column.action = Boolean(column.node.action);
            column.width = column.node.width ? parseInt(column.node.width, 10) : null;
        }
        this.set('_columns', this._columns.slice());
        this.set('_columnOrder', this._mergeColumnOrder(this._leafKeysInDom(), savedOrder));
        requestAnimationFrame(() => this.reactToResize());
        this._notifyColumnLayoutChanged();
    }

    _isRowActive(row, selected, selectedList, multiSelect) {
        return multiSelect ? selectedList.includes(row) : row === selected;
    }

    _changeColumnSort(column, sort, init) {
        const sorts = [...this.data.sorts || []];
        const ind = sorts.findIndex(item => item.field === column.field);
        if (ind >= 0) {
            sorts.splice(ind, 1);
        }

        const newSort = {
            field: column.field,
            sort
        };

        sorts.splice(0, 0, newSort);

        // If sort was set on the grid, apply it silently without a mutation notification
        // Otherwise a sort click triggers a mutation and dataset reload
        if (init) {
            this.data.sorts = sorts;
        } else {
            this.set('data.sorts', sorts);
        }
    }

    _changeColumnWidth(column, width, init) {
        if (!init) {
            this.set(`_columns.${column.index}.width`, width);
        }
    }

    _getSlotName(index) {
        return `column-${index}`;
    }

    async beforeSelect() {
        return true;
    }

    _itemSelected(item, selectedList) {
        return this.multiSelect && selectedList.filter(x => x === item).length > 0;
    }

    async _onRowClick(event) {
        if (event.model.row instanceof PlaceHolder) return;

        const res = await this.beforeSelect(event.model.row);
        if (!res) {
            return false;
        }

        // Ensure the selected row is still in the visible data (e.g. after inline row delete)
        if (event.model.row && this._vdata.includes(event.model.row)) {
            this.selected = event.model.row;
        }

        this.dispatchEvent(new CustomEvent('rowClick', { detail: { model: this.selected } }));
    }

    _onRowDblClick(event) {
        const ev = new CustomEvent('rowDblclick');
        ev.model = event.model;
        ev.originalEvent = event;
        this.dispatchEvent(ev);

        if (this.tree) {
            this._onTreeNodeClick(event);
        }
    }

    _onTreeNodeClick(event) {
        event.stopPropagation();
        if (event.model.row._haschildren === false) {
            return;
        }
        const idx = this.data.indexOf(event.model.row);
        this.set(`data.${idx}._opened`, !event.model.row._opened);
    }

    _onRowContextMenu(event) {
        if (event.model?.row instanceof PlaceHolder) return;

        const customEvent = new CustomEvent('rowContextMenu', { cancelable: true });
        customEvent.model = event.model;
        customEvent.originalEvent = event;

        this.dispatchEvent(customEvent);

        if (customEvent.defaultPrevented) event.preventDefault();
    }

    _getRowMargin(row, index) {
        if (index === Number(this.treeColumn) && (this.tree)) {
            return `margin-left: ${row._level * 16 + 'px'}`;
        }
        return 'display:none;';
    }

    _getTreeIcon(row) {
        if (!row._haschildren) {
            return '';
        }

        return row._opened ? 'chevron-down-s' : 'chevron-right-s';
    }

    _selectedObserver(val, old, mutation) {
        if (!val) {
            return;
        }

        if (this.tree) {
            const parents = [];

            while (val._pitem) {
                val = val._pitem;
                parents.push(val);
            }

            parents.reverse().forEach((el) => {
                if (!el._opened) {
                    const idx = this.data.indexOf(el);
                    this.set(`data.${idx}._opened`, true);
                }
            });
        }

        if (mutation.path !== 'selected') {
            this.forwardNotify(mutation, `selected`, `data.${this.data.indexOf(this.selected)}`);
        }
    }

    _treeModeChange() {
        if (this.data.control && this.tree) {
            this.data.control.treeMode = {
                hidValue: undefined,
                keyField: this.keyField,
                hidField: this.pkeyField,
                filterByHid: false
            };
        } else if (this.data.control) {
            delete this.data.control.treeMode;
        }
    }

    _onSelect(event) {
        const idx = this.selectedList.indexOf(event.model.row);
        if (idx === -1) {
            this.push('selectedList', event.model.row);
        } else {
            this.splice('selectedList', idx, 1);
        }
    }

    getTemplateForCell(tree, multiSelect, externalSelect, index) {
        const showTree = tree && (index === Number(this.treeColumn));
        const showMultiSelect = multiSelect && (index === Number(this.multiSelectColumn));

        if (!showTree && !showMultiSelect) {
            return undefined;
        }

        if (showTree && showMultiSelect) {
            return externalSelect
                ? PlTable.treeFirstCheckboxCellExternalTemplate
                : PlTable.treeFirstCheckboxCellTemplate;
        }

        if (showTree) {
            return PlTable.treeFirstCellTemplate;
        }

        if (showMultiSelect) {
            return externalSelect
                ? PlTable.checkboxCellExternalTemplate
                : PlTable.checkboxCellTemplate;
        }
    }

    _isPlaceholder(row) {
        return row instanceof PlaceHolder;
    }

    _customRowTemplateObserver(customRowTemplate) {
        if (customRowTemplate) this.$.scroller.sTpl = customRowTemplate;
    }

    onCellMouseEnter(event) {
        event.target._item.column.node._tooltip?.onMouseEnter(event, event.target._item._ti.ctx);
    }

    _observeColumnReorder(enabled) {
        if (enabled) void this._ensureColumnReorder();
        else {
            this._columnReorderCtl?.detach();
            this._columnReorderCtl = undefined;
        }
    }

    async _ensureColumnReorder() {
        if (!this.columnReorder) return;
        if (!this._columnReorderLoad) {
            this._columnReorderLoad = import('./pl-table-settings.js')
                .then(({ attachColumnReorder }) => attachColumnReorder);
        }
        const attach = await this._columnReorderLoad;
        if (!this.columnReorder) return;
        if (!this._columnReorderCtl) this._columnReorderCtl = attach(this);
        else this._columnReorderCtl.bind();
    }
}

customElements.define('pl-table', PlTable);
