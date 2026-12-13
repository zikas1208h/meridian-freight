import type { PriceLevel } from './types.ts';

const Color = {
  RED: 0,
  BLACK: 1,
} as const;
type Color = (typeof Color)[keyof typeof Color];

export class RBNode {
  price: number;
  level: PriceLevel;
  color: Color;
  left: RBNode | null = null;
  right: RBNode | null = null;
  parent: RBNode | null = null;

  constructor(price: number, level: PriceLevel, color: Color = Color.RED) {
    this.price = price;
    this.level = level;
    this.color = color;
  }
}

/**
 * Custom Red-Black Tree keyed by fixed-point integer priceTicks.
 * Maintains O(1) cached minNode (best ask) and maxNode (best bid) pointers.
 */
export class PriceTree {
  private root: RBNode | null = null;
  private minNode: RBNode | null = null;
  private maxNode: RBNode | null = null;
  private _size = 0;

  get size(): number {
    return this._size;
  }

  clear(): void {
    this.root = null;
    this.minNode = null;
    this.maxNode = null;
    this._size = 0;
  }

  getBestMin(): PriceLevel | null {
    return this.minNode !== null ? this.minNode.level : null;
  }

  getBestMax(): PriceLevel | null {
    return this.maxNode !== null ? this.maxNode.level : null;
  }

  getBestMinNode(): RBNode | null {
    return this.minNode;
  }

  getBestMaxNode(): RBNode | null {
    return this.maxNode;
  }

  find(price: number): PriceLevel | null {
    let curr = this.root;
    while (curr !== null) {
      if (price < curr.price) {
        curr = curr.left;
      } else if (price > curr.price) {
        curr = curr.right;
      } else {
        return curr.level;
      }
    }
    return null;
  }

  findNode(price: number): RBNode | null {
    let curr = this.root;
    while (curr !== null) {
      if (price < curr.price) {
        curr = curr.left;
      } else if (price > curr.price) {
        curr = curr.right;
      } else {
        return curr;
      }
    }
    return null;
  }

  getOrInsert(price: number): PriceLevel {
    if (this.root === null) {
      const level = PriceTree.createLevel(price);
      const node = new RBNode(price, level, Color.BLACK);
      this.root = node;
      this.minNode = node;
      this.maxNode = node;
      this._size = 1;
      return level;
    }

    let curr: RBNode | null = this.root;
    let parent: RBNode = this.root;
    while (curr !== null) {
      parent = curr;
      if (price < curr.price) {
        curr = curr.left;
      } else if (price > curr.price) {
        curr = curr.right;
      } else {
        return curr.level;
      }
    }

    const level = PriceTree.createLevel(price);
    const node = new RBNode(price, level, Color.RED);
    node.parent = parent;
    if (price < parent.price) {
      parent.left = node;
    } else {
      parent.right = node;
    }

    if (this.minNode === null || price < this.minNode.price) {
      this.minNode = node;
    }
    if (this.maxNode === null || price > this.maxNode.price) {
      this.maxNode = node;
    }

    this._size++;
    this.fixInsert(node);
    return level;
  }

  deletePrice(price: number): boolean {
    const node = this.findNode(price);
    if (node === null) return false;
    this.deleteNode(node);
    return true;
  }

  deleteNode(z: RBNode): void {
    const wasMin = z === this.minNode;
    const wasMax = z === this.maxNode;

    let y: RBNode = z;
    let yOriginalColor = y.color;
    let x: RBNode | null = null;
    let xParent: RBNode | null = null;

    if (z.left === null) {
      x = z.right;
      xParent = z.parent;
      this.transplant(z, z.right);
    } else if (z.right === null) {
      x = z.left;
      xParent = z.parent;
      this.transplant(z, z.left);
    } else {
      y = this.subtreeMin(z.right);
      yOriginalColor = y.color;
      x = y.right;
      if (y.parent === z) {
        xParent = y;
      } else {
        xParent = y.parent;
        this.transplant(y, y.right);
        y.right = z.right;
        if (y.right !== null) y.right.parent = y;
      }
      this.transplant(z, y);
      y.left = z.left;
      if (y.left !== null) y.left.parent = y;
      y.color = z.color;
    }

    this._size--;

    if (yOriginalColor === Color.BLACK) {
      this.fixDelete(x, xParent);
    }

    if (this.root === null) {
      this.minNode = null;
      this.maxNode = null;
    } else {
      if (wasMin) {
        this.minNode = this.subtreeMin(this.root);
      }
      if (wasMax) {
        this.maxNode = this.subtreeMax(this.root);
      }
    }
  }

  /**
   * Iterates levels in ascending price order (asks: lowest to highest).
   */
  iterateAsc(limit: number, fn: (level: PriceLevel) => boolean | void): void {
    if (this.root === null || limit <= 0) return;
    let curr: RBNode | null = this.minNode;
    let count = 0;
    while (curr !== null && count < limit) {
      const next = this.successor(curr);
      const cont = fn(curr.level);
      count++;
      if (cont === false) break;
      curr = next;
    }
  }

  /**
   * Iterates levels in descending price order (bids: highest to lowest).
   */
  iterateDesc(limit: number, fn: (level: PriceLevel) => boolean | void): void {
    if (this.root === null || limit <= 0) return;
    let curr: RBNode | null = this.maxNode;
    let count = 0;
    while (curr !== null && count < limit) {
      const prev = this.predecessor(curr);
      const cont = fn(curr.level);
      count++;
      if (cont === false) break;
      curr = prev;
    }
  }

  /**
   * Full Red-Black Tree + cached min/max invariant verification for tests.
   */
  verifyInvariants(): { valid: boolean; error?: string; blackHeight: number } {
    if (this.root === null) {
      if (this._size !== 0 || this.minNode !== null || this.maxNode !== null) {
        return { valid: false, error: 'Non-empty metadata on empty tree', blackHeight: 0 };
      }
      return { valid: true, blackHeight: 1 };
    }

    if (this.root.color !== Color.BLACK) {
      return { valid: false, error: 'Root is not BLACK', blackHeight: 0 };
    }

    if (this.root.parent !== null) {
      return { valid: false, error: 'Root parent is not null', blackHeight: 0 };
    }

    let counted = 0;
    const expectedMin = this.subtreeMin(this.root);
    const expectedMax = this.subtreeMax(this.root);
    if (this.minNode !== expectedMin) {
      return { valid: false, error: 'Cached minNode mismatch', blackHeight: 0 };
    }
    if (this.maxNode !== expectedMax) {
      return { valid: false, error: 'Cached maxNode mismatch', blackHeight: 0 };
    }

    const check = (
      node: RBNode | null,
      minBound: number,
      maxBound: number,
    ): { ok: boolean; bh: number; err?: string } => {
      if (node === null) return { ok: true, bh: 1 };
      counted++;
      if (node.price <= minBound || node.price >= maxBound) {
        return { ok: false, bh: 0, err: `BST violation at price ${node.price}` };
      }
      if (node.left !== null && node.left.parent !== node) {
        return { ok: false, bh: 0, err: `Left parent pointer mismatch at ${node.price}` };
      }
      if (node.right !== null && node.right.parent !== node) {
        return { ok: false, bh: 0, err: `Right parent pointer mismatch at ${node.price}` };
      }
      if (node.color === Color.RED) {
        if (
          (node.left !== null && node.left.color === Color.RED) ||
          (node.right !== null && node.right.color === Color.RED)
        ) {
          return { ok: false, bh: 0, err: `Red-Red violation at ${node.price}` };
        }
      }
      const leftRes = check(node.left, minBound, node.price);
      if (!leftRes.ok) return leftRes;
      const rightRes = check(node.right, node.price, maxBound);
      if (!rightRes.ok) return rightRes;
      if (leftRes.bh !== rightRes.bh) {
        return {
          ok: false,
          bh: 0,
          err: `Black height mismatch at ${node.price}: ${leftRes.bh} vs ${rightRes.bh}`,
        };
      }
      return {
        ok: true,
        bh: leftRes.bh + (node.color === Color.BLACK ? 1 : 0),
      };
    };

    const res = check(this.root, -Infinity, Infinity);
    if (!res.ok) {
      return { valid: false, error: res.err, blackHeight: 0 };
    }
    if (counted !== this._size) {
      return {
        valid: false,
        error: `Size mismatch: counted ${counted} vs _size ${this._size}`,
        blackHeight: res.bh,
      };
    }
    return { valid: true, blackHeight: res.bh };
  }

  private static createLevel(price: number): PriceLevel {
    return {
      price,
      totalQty: 0,
      orderCount: 0,
      head: null,
      tail: null,
    };
  }

  private subtreeMin(node: RBNode): RBNode {
    let curr = node;
    while (curr.left !== null) curr = curr.left;
    return curr;
  }

  private subtreeMax(node: RBNode): RBNode {
    let curr = node;
    while (curr.right !== null) curr = curr.right;
    return curr;
  }

  private successor(node: RBNode): RBNode | null {
    if (node.right !== null) {
      return this.subtreeMin(node.right);
    }
    let curr: RBNode = node;
    let p = curr.parent;
    while (p !== null && curr === p.right) {
      curr = p;
      p = p.parent;
    }
    return p;
  }

  private predecessor(node: RBNode): RBNode | null {
    if (node.left !== null) {
      return this.subtreeMax(node.left);
    }
    let curr: RBNode = node;
    let p = curr.parent;
    while (p !== null && curr === p.left) {
      curr = p;
      p = p.parent;
    }
    return p;
  }

  private rotateLeft(x: RBNode): void {
    const y = x.right!;
    x.right = y.left;
    if (y.left !== null) {
      y.left.parent = x;
    }
    y.parent = x.parent;
    if (x.parent === null) {
      this.root = y;
    } else if (x === x.parent.left) {
      x.parent.left = y;
    } else {
      x.parent.right = y;
    }
    y.left = x;
    x.parent = y;
  }

  private rotateRight(y: RBNode): void {
    const x = y.left!;
    y.left = x.right;
    if (x.right !== null) {
      x.right.parent = y;
    }
    x.parent = y.parent;
    if (y.parent === null) {
      this.root = x;
    } else if (y === y.parent.right) {
      y.parent.right = x;
    } else {
      y.parent.left = x;
    }
    x.right = y;
    y.parent = x;
  }

  private transplant(u: RBNode, v: RBNode | null): void {
    if (u.parent === null) {
      this.root = v;
    } else if (u === u.parent.left) {
      u.parent.left = v;
    } else {
      u.parent.right = v;
    }
    if (v !== null) {
      v.parent = u.parent;
    }
  }

  private fixInsert(z: RBNode): void {
    while (z.parent !== null && z.parent.color === Color.RED) {
      const gp = z.parent.parent;
      if (gp === null) break;
      if (z.parent === gp.left) {
        const y = gp.right;
        if (y !== null && y.color === Color.RED) {
          z.parent.color = Color.BLACK;
          y.color = Color.BLACK;
          gp.color = Color.RED;
          z = gp;
        } else {
          if (z === z.parent.right) {
            z = z.parent;
            this.rotateLeft(z);
          }
          z.parent!.color = Color.BLACK;
          gp.color = Color.RED;
          this.rotateRight(gp);
        }
      } else {
        const y = gp.left;
        if (y !== null && y.color === Color.RED) {
          z.parent.color = Color.BLACK;
          y.color = Color.BLACK;
          gp.color = Color.RED;
          z = gp;
        } else {
          if (z === z.parent.left) {
            z = z.parent;
            this.rotateRight(z);
          }
          z.parent!.color = Color.BLACK;
          gp.color = Color.RED;
          this.rotateLeft(gp);
        }
      }
    }
    if (this.root !== null) {
      this.root.color = Color.BLACK;
    }
  }

  private fixDelete(x: RBNode | null, xParent: RBNode | null): void {
    let curr = x;
    let parent = xParent;

    while (curr !== this.root && (curr === null || curr.color === Color.BLACK)) {
      if (parent === null) break;
      if (curr === parent.left) {
        let w = parent.right;
        if (w !== null && w.color === Color.RED) {
          w.color = Color.BLACK;
          parent.color = Color.RED;
          this.rotateLeft(parent);
          w = parent.right;
        }
        if (
          w === null ||
          ((w.left === null || w.left.color === Color.BLACK) &&
            (w.right === null || w.right.color === Color.BLACK))
        ) {
          if (w !== null) w.color = Color.RED;
          curr = parent;
          parent = curr.parent;
        } else {
          if (w.right === null || w.right.color === Color.BLACK) {
            if (w.left !== null) w.left.color = Color.BLACK;
            w.color = Color.RED;
            this.rotateRight(w);
            w = parent.right;
          }
          if (w !== null) {
            w.color = parent.color;
            if (w.right !== null) w.right.color = Color.BLACK;
          }
          parent.color = Color.BLACK;
          this.rotateLeft(parent);
          curr = this.root;
          break;
        }
      } else {
        let w = parent.left;
        if (w !== null && w.color === Color.RED) {
          w.color = Color.BLACK;
          parent.color = Color.RED;
          this.rotateRight(parent);
          w = parent.left;
        }
        if (
          w === null ||
          ((w.right === null || w.right.color === Color.BLACK) &&
            (w.left === null || w.left.color === Color.BLACK))
        ) {
          if (w !== null) w.color = Color.RED;
          curr = parent;
          parent = curr.parent;
        } else {
          if (w.left === null || w.left.color === Color.BLACK) {
            if (w.right !== null) w.right.color = Color.BLACK;
            w.color = Color.RED;
            this.rotateLeft(w);
            w = parent.left;
          }
          if (w !== null) {
            w.color = parent.color;
            if (w.left !== null) w.left.color = Color.BLACK;
          }
          parent.color = Color.BLACK;
          this.rotateRight(parent);
          curr = this.root;
          break;
        }
      }
    }
    if (curr !== null) {
      curr.color = Color.BLACK;
    }
  }
}
