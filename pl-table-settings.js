import { css } from 'polylib';

/**
 * Header column reorder for pl-table (drag-and-drop in the header row).
 *
 * Loaded on demand when the table has column-reorder: pl-table imports this file
 * and calls attachColumnReorder(table). The controller rewrites _columnOrder
 * (visual order); light DOM / markup order is left unchanged.
 */
export function attachColumnReorder(table) {
    return new ColumnReorderController(table);
}

function leafKeys(table, column) {
    if (!column._isHeaderColumn) {
        const key = table._columnKey(column);
        return key ? [key] : [];
    }
    return table._ordered(
        table._columns.filter(item => !item._isHeaderColumn && column.node.contains(item.node) && table._columnKey(item)),
        { leaves: true }
    ).map(item => table._columnKey(item));
}

function zoneOf(column) {
    return column.action ? 2 : column.fixed ? 0 : 1;
}

class ColumnReorderController {
    static dragCss = css`
        #header[pl-column-dnd] .headerEl {
            cursor: grab;
        }

        #header[pl-column-dnd-no-select],
        #header[pl-column-dnd-no-select] * {
            user-select: none !important;
        }

        #header[pl-column-dnd-no-select] .column-resizer {
            pointer-events: none;
        }

        .headerEl[pl-column-dnd-source] {
            opacity: 0.35;
        }

        .headerEl[pl-column-dnd-drag] {
            position: fixed !important;
            z-index: 20;
            pointer-events: none;
            opacity: 0.72;
            box-shadow: var(--pl-shadow-dropdown, 0 4px 16px color-mix(in srgb, var(--pl-text-color) 18%, transparent));
            cursor: grabbing !important;
            grid-area: unset !important;
            background-color: var(--pl-grey-lightest);
        }

        [pl-column-dnd-indicator] {
            position: absolute;
            width: 4px;
            margin-left: -2px;
            border-radius: 2px;
            background: color-mix(in srgb, var(--pl-primary-base) 80%, transparent);
            pointer-events: none;
            z-index: 15;
        }

        [pl-column-dnd-indicator][hidden] {
            display: none;
        }
    `;

    /** @param {any} table */
    constructor(table) {
        this._table = table;
        this._bound = false;
        this._drag = undefined;
        this._frameId = undefined;

        this._onPointerDown = event => this._onColumnDragDown(event);
        this._onPointerMove = event => this._onColumnDragMove(event);
        this._onPointerUp = event => this._onColumnDragUp(event);
        this._onPointerCancel = () => this._endColumnDrag();
        this._onDragScroll = () => {
            if (this._drag?.active) this._paintColumnDrag(this._drag);
        };
        this._onSelectStart = (event) => {
            event.preventDefault();
        };

        this.bind();
    }

    get activeDrag() {
        return this._drag;
    }

    bind() {
        const header = this._table.$?.header;
        if (this._bound || !header) return;
        this._bound = true;
        header.setAttribute('pl-column-dnd', '');
        header.addEventListener('pointerdown', this._onPointerDown);
        // Same as pl-data-dnd: gesture styles into the table shadow root once.
        const root = this._table.shadowRoot;
        const sheet = this.constructor.dragCss;
        if (root?.adoptedStyleSheets && !root.adoptedStyleSheets.includes(sheet)) {
            root.adoptedStyleSheets.push(sheet);
        }
    }

    detach() {
        this._endColumnDrag();
        if (!this._bound) return;
        this._bound = false;
        const header = this._table.$?.header;
        header?.removeAttribute('pl-column-dnd');
        header?.removeEventListener('pointerdown', this._onPointerDown);
    }

    _onColumnDragDown(event) {
        const table = this._table;
        if (!table.columnReorder || event.button !== 0 || this._drag) return;
        const path = event.composedPath();
        if (path.some(node => node.classList?.contains('column-resizer') || node.classList?.contains('column-sort'))) {
            return;
        }

        const headerEl = path.find(node => node.classList?.contains('headerEl'));
        if (!headerEl) return;
        const columnClass = [...headerEl.classList].find(name => name.startsWith('column-'));
        const column = table._columns.find(item => item.class === columnClass);
        // No stable column-id/field → nothing to persist; do not start drag.
        if (!column || column.reorderable === false || leafKeys(table, column).length === 0) return;

        this._drag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            clientX: event.clientX,
            clientY: event.clientY,
            column,
            headerEl,
            active: false
        };
        const doc = table.ownerDocument;
        doc.addEventListener('pointermove', this._onPointerMove);
        doc.addEventListener('pointerup', this._onPointerUp);
        doc.addEventListener('pointercancel', this._onPointerCancel);
    }

    _onColumnDragMove(event) {
        const drag = this._drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag.clientX = event.clientX;
        drag.clientY = event.clientY;
        if (!drag.active) {
            if (Math.abs(drag.clientX - drag.startX) < 6 && Math.abs(drag.clientY - drag.startY) < 6) return;
            this._startColumnDrag(drag);
            if (!this._drag?.active) return;
        }
        event.preventDefault();
        this._paintColumnDrag(drag);
    }

    _onColumnDragUp(event) {
        const drag = this._drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        if (
            drag.active
            && drag.insertAt !== drag.fromIndex
            && this._pointInHeader(event.clientX, event.clientY)
        ) {
            this._commitColumnDrag(drag);
        }
        this._endColumnDrag();
    }

    _pointInHeader(clientX, clientY) {
        const rect = this._table.$.header.getBoundingClientRect();
        if (clientX < rect.left || clientX > rect.right) return false;
        return clientY >= rect.top && clientY <= rect.bottom;
    }

    _startColumnDrag(drag) {
        const table = this._table;
        const parent = drag.column.node.parentElement;
        const zone = zoneOf(drag.column);
        drag.peers = table._ordered(table._columns.filter(item => (
            item.node.parentElement === parent && zoneOf(item) === zone
        )));
        drag.fromIndex = drag.peers.indexOf(drag.column);
        drag.insertAt = drag.fromIndex;
        if (drag.fromIndex < 0 || drag.peers.length < 2) {
            this._endColumnDrag();
            return;
        }

        drag.active = true;
        table.$.header.setAttribute('pl-column-dnd-no-select', '');
        table.$.header.addEventListener('selectstart', this._onSelectStart);
        table.ownerDocument.getSelection()?.removeAllRanges();
        drag.headerEl.setAttribute('pl-column-dnd-source', '');

        const rect = drag.headerEl.getBoundingClientRect();
        drag.offsetX = drag.clientX - rect.left;
        drag.offsetY = drag.clientY - rect.top;
        drag.ghost = drag.headerEl.cloneNode(true);
        drag.ghost.removeAttribute('pl-column-dnd-source');
        drag.ghost.setAttribute('pl-column-dnd-drag', '');
        drag.ghost.style.width = `${rect.width}px`;
        drag.ghost.style.height = `${rect.height}px`;
        drag.ghost.style.left = `${rect.left}px`;
        drag.ghost.style.top = `${rect.top}px`;
        table.$.headerContainer.appendChild(drag.ghost);

        drag.indicator = document.createElement('div');
        drag.indicator.setAttribute('pl-column-dnd-indicator', '');
        table.$.headerContainer.appendChild(drag.indicator);
        table.$.container.addEventListener('scroll', this._onDragScroll, { passive: true });
        this._paintColumnDrag(drag);

        const tick = () => {
            if (!this._drag?.active) return;
            this.autoscrollColumnDrag(this._drag);
            this._frameId = requestAnimationFrame(tick);
        };
        this._frameId = requestAnimationFrame(tick);
    }

    /**
     * Horizontal autoscroll while dragging near the visible edges of #container
     * (same idea as pl-data-dnd vertical edge scroll).
     */
    autoscrollColumnDrag(drag) {
        const scrollEl = this._table.$.container;
        const { left, right, width } = scrollEl.getBoundingClientRect();
        const edge = Math.max(40, width * 0.15);
        const pointerX = drag.clientX;
        let edgeRatio = 0;
        if (pointerX < left + edge) edgeRatio = (pointerX - left - edge) / edge;
        else if (pointerX > right - edge) edgeRatio = (pointerX - (right - edge)) / edge;
        const speed = Math.sign(edgeRatio) * (Math.min(Math.abs(edgeRatio), 1) ** 2);
        if (!speed) return;

        const maxScroll = scrollEl.scrollWidth - scrollEl.clientWidth;
        if (maxScroll <= 0) return;
        const next = Math.max(0, Math.min(maxScroll, scrollEl.scrollLeft + Math.ceil(18 * speed)));
        if (Math.abs(next - scrollEl.scrollLeft) < 0.5) return;
        scrollEl.scrollLeft = next;
    }

    _headerRect(column) {
        return this._table.root.querySelector(`.headerEl.${column.class}`)?.getBoundingClientRect();
    }

    _paintColumnDrag(drag) {
        drag.ghost.style.left = `${drag.clientX - drag.offsetX}px`;
        drag.ghost.style.top = `${drag.clientY - drag.offsetY}px`;

        if (!this._pointInHeader(drag.clientX, drag.clientY)) {
            drag.insertAt = drag.fromIndex;
            drag.indicator.hidden = true;
            return;
        }

        const others = drag.peers.toSpliced(drag.fromIndex, 1);
        let insertAt = others.length;
        for (let index = 0; index < others.length; index++) {
            const rect = this._headerRect(others[index]);
            if (rect && drag.clientX < rect.left + rect.width / 2) {
                insertAt = index;
                break;
            }
        }
        drag.insertAt = insertAt;

        const containerRect = this._table.$.headerContainer.getBoundingClientRect();
        let indicatorX = containerRect.left;
        if (insertAt < others.length) {
            const target = this._headerRect(others[insertAt]);
            if (target) indicatorX = target.left;
        } else if (others.length > 0) {
            const target = this._headerRect(others[others.length - 1]);
            if (target) indicatorX = target.right;
        }

        // headerContainer scrolls with #container; getBoundingClientRect already includes scroll.
        const levelRect = drag.headerEl.getBoundingClientRect();
        drag.indicator.hidden = false;
        drag.indicator.style.left = `${indicatorX - containerRect.left}px`;
        drag.indicator.style.top = `${levelRect.top - containerRect.top}px`;
        drag.indicator.style.height = `${levelRect.height}px`;
    }

    _commitColumnDrag(drag) {
        const table = this._table;
        const peers = [...drag.peers];
        const [moved] = peers.splice(drag.fromIndex, 1);
        peers.splice(drag.insertAt, 0, moved);
        // Rewrite the moved key block in place; order already complete — no merge.
        const block = peers.flatMap(peer => leafKeys(table, peer));
        const movedKeys = new Set(block);
        if (movedKeys.size === 0) return;
        const next = [];
        let inserted = false;
        for (const key of table._columnOrder) {
            if (movedKeys.has(key)) {
                if (!inserted) { next.push(...block); inserted = true; }
                continue;
            }
            next.push(key);
        }
        if (!inserted) next.push(...block);
        table.set('_columnOrder', next);
        requestAnimationFrame(() => table.reactToResize());
        table._notifyColumnLayoutChanged();
    }

    _endColumnDrag() {
        const table = this._table;
        const drag = this._drag;
        this._drag = undefined;
        if (this._frameId) {
            cancelAnimationFrame(this._frameId);
            this._frameId = undefined;
        }
        table.$.container?.removeEventListener('scroll', this._onDragScroll);
        const doc = table.ownerDocument;
        doc?.removeEventListener('pointermove', this._onPointerMove);
        doc?.removeEventListener('pointerup', this._onPointerUp);
        doc?.removeEventListener('pointercancel', this._onPointerCancel);
        table.$.header?.removeEventListener('selectstart', this._onSelectStart);
        table.$.header?.removeAttribute('pl-column-dnd-no-select');
        if (!drag) return;
        drag.headerEl?.removeAttribute('pl-column-dnd-source');
        drag.ghost?.remove();
        drag.indicator?.remove();
    }
}
