import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_EXPENSE_CATEGORIES = [
  { id: 'subscriptions', name: 'Подписки', icon: '📺', system: true },
  { id: 'utilities', name: 'Коммуналка', icon: '💡', system: true },
  { id: 'products', name: 'Продукты', icon: '🛒', system: true },
  { id: 'rent', name: 'Аренда', icon: '🏠', system: true },
  { id: 'transport', name: 'Транспорт', icon: '🚗', system: true },
  { id: 'health', name: 'Здоровье', icon: '💊', system: true },
  { id: 'entertainment', name: 'Развлечения', icon: '🎮', system: true },
  { id: 'clothing', name: 'Одежда', icon: '👕', system: true },
  { id: 'education', name: 'Образование', icon: '📚', system: true },
  { id: 'other_expense', name: 'Прочее', icon: '📦', system: true }
];

export const DEFAULT_INCOME_CATEGORIES = [
  { id: 'salary', name: 'Зарплата', icon: '💼', system: true },
  { id: 'freelance', name: 'Подработка', icon: '🔧', system: true },
  { id: 'bonus', name: 'Премия', icon: '🎁', system: true },
  { id: 'investments', name: 'Инвестиции', icon: '📈', system: true },
  { id: 'gifts', name: 'Подарки', icon: '🎉', system: true },
  { id: 'other_income', name: 'Прочее', icon: '💰', system: true }
];

export const DEFAULT_SETTINGS = {
  currency: '₽',
  theme: 'light'
};

function slugifyCategory(name) {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh',
    з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
    п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
    ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
  };

  const transliterated = String(name)
    .trim()
    .toLowerCase()
    .split('')
    .map((ch) => (ch in map ? map[ch] : ch))
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return transliterated || `cat_${Date.now().toString(36)}`;
}

export class FinanceDatabase {
  /**
   * @param {string} dbPath Path to SQLite database file or ':memory:'
   */
  constructor(dbPath = path.join(process.cwd(), 'data', 'finance.db')) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedDefaults();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '📦',
        system INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
        category_id TEXT NOT NULL,
        amount REAL NOT NULL CHECK (amount > 0),
        description TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_transactions_date_created
        ON transactions (date DESC, created_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  seedDefaults() {
    const catCount = this.db.prepare('SELECT COUNT(*) AS count FROM categories').get().count;
    if (catCount === 0) {
      const insertCat = this.db.prepare(
        'INSERT INTO categories (id, type, name, icon, system) VALUES (?, ?, ?, ?, ?)'
      );
      for (const cat of DEFAULT_EXPENSE_CATEGORIES) {
        insertCat.run(cat.id, 'expense', cat.name, cat.icon, cat.system ? 1 : 0);
      }
      for (const cat of DEFAULT_INCOME_CATEGORIES) {
        insertCat.run(cat.id, 'income', cat.name, cat.icon, cat.system ? 1 : 0);
      }
    }

    const insertSetting = this.db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    );
    insertSetting.run('currency', DEFAULT_SETTINGS.currency);
    insertSetting.run('theme', DEFAULT_SETTINGS.theme);
  }

  getState() {
    return {
      transactions: this.getTransactions(),
      categories: this.getCategories(),
      settings: this.getSettings()
    };
  }

  // --- Transactions ---

  getTransactions(filters = {}) {
    const clauses = [];
    const params = [];

    if (filters.type === 'income' || filters.type === 'expense') {
      clauses.push('type = ?');
      params.push(filters.type);
    }
    if (filters.categoryId) {
      clauses.push('category_id = ?');
      params.push(String(filters.categoryId));
    }
    if (filters.startDate) {
      clauses.push('date >= ?');
      params.push(String(filters.startDate));
    }
    if (filters.endDate) {
      clauses.push('date <= ?');
      params.push(String(filters.endDate));
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT id, type, category_id AS categoryId, amount, description, date, created_at AS createdAt
         FROM transactions ${where}
         ORDER BY date DESC, created_at DESC`
      )
      .all(...params);

    return rows;
  }

  addTransaction(input) {
    const type = input.type === 'income' ? 'income' : 'expense';
    const amount = Math.round(Number(input.amount) * 100) / 100;
    const categoryId = String(input.categoryId || '').trim();
    const date = String(input.date || '').trim();
    const description = String(input.description || '').trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Сумма должна быть больше 0');
    }
    if (!categoryId) {
      throw new Error('Выберите категорию');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('Укажите корректную дату (YYYY-MM-DD)');
    }

    const tx = {
      id: input.id && typeof input.id === 'string' ? input.id : randomUUID(),
      type,
      categoryId,
      amount,
      description,
      date,
      createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now()
    };

    this.db
      .prepare(
        `INSERT INTO transactions (id, type, category_id, amount, description, date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(tx.id, tx.type, tx.categoryId, tx.amount, tx.description, tx.date, tx.createdAt);

    return tx;
  }

  updateTransaction(id, updates) {
    const existing = this.db
      .prepare(
        `SELECT id, type, category_id AS categoryId, amount, description, date, created_at AS createdAt
         FROM transactions WHERE id = ?`
      )
      .get(id);

    if (!existing) return null;

    const next = {
      id: existing.id,
      type: updates.type !== undefined ? (updates.type === 'income' ? 'income' : 'expense') : existing.type,
      categoryId: updates.categoryId !== undefined ? String(updates.categoryId).trim() : existing.categoryId,
      amount:
        updates.amount !== undefined
          ? Math.round(Number(updates.amount) * 100) / 100
          : existing.amount,
      description:
        updates.description !== undefined
          ? String(updates.description).trim()
          : existing.description,
      date: updates.date !== undefined ? String(updates.date).trim() : existing.date,
      createdAt: existing.createdAt
    };

    if (!Number.isFinite(next.amount) || next.amount <= 0) {
      throw new Error('Сумма должна быть больше 0');
    }
    if (!next.categoryId) {
      throw new Error('Выберите категорию');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) {
      throw new Error('Укажите корректную дату (YYYY-MM-DD)');
    }

    this.db
      .prepare(
        `UPDATE transactions
         SET type = ?, category_id = ?, amount = ?, description = ?, date = ?
         WHERE id = ?`
      )
      .run(next.type, next.categoryId, next.amount, next.description, next.date, next.id);

    return next;
  }

  deleteTransaction(id) {
    const res = this.db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // --- Categories ---

  getCategories() {
    const rows = this.db
      .prepare('SELECT id, type, name, icon, system FROM categories ORDER BY rowid ASC')
      .all();

    const result = { expense: [], income: [] };
    for (const row of rows) {
      result[row.type].push({
        id: row.id,
        name: row.name,
        icon: row.icon,
        system: Boolean(row.system)
      });
    }
    return result;
  }

  addCategory(type, category) {
    if (type !== 'income' && type !== 'expense') {
      throw new Error('Неверный тип категории');
    }
    const name = String(category?.name || '').trim();
    if (!name) {
      throw new Error('Название категории обязательно');
    }
    const icon = String(category?.icon || '📦').trim() || '📦';

    const baseId = category.id ? slugifyCategory(category.id) : slugifyCategory(name);
    let uniqueId = baseId;
    let counter = 1;
    const existingIds = new Set(
      this.db.prepare('SELECT id FROM categories').all().map((r) => r.id)
    );
    while (existingIds.has(uniqueId)) {
      uniqueId = `${baseId}_${counter++}`;
    }

    const newCat = {
      id: uniqueId,
      name,
      icon,
      system: false
    };

    this.db
      .prepare('INSERT INTO categories (id, type, name, icon, system) VALUES (?, ?, ?, ?, 0)')
      .run(newCat.id, type, newCat.name, newCat.icon);

    return newCat;
  }

  updateCategory(type, id, updates) {
    if (type !== 'income' && type !== 'expense') return null;

    const existing = this.db
      .prepare('SELECT id, type, name, icon, system FROM categories WHERE id = ? AND type = ?')
      .get(id, type);
    if (!existing) return null;

    const name =
      updates.name !== undefined ? String(updates.name).trim() : existing.name;
    if (!name) {
      throw new Error('Название категории обязательно');
    }
    const icon =
      updates.icon !== undefined ? String(updates.icon).trim() || '📦' : existing.icon;

    this.db
      .prepare('UPDATE categories SET name = ?, icon = ? WHERE id = ? AND type = ?')
      .run(name, icon, id, type);

    return {
      id: existing.id,
      name,
      icon,
      system: Boolean(existing.system)
    };
  }

  deleteCategory(type, id) {
    if (type !== 'income' && type !== 'expense') return false;

    const existing = this.db
      .prepare('SELECT id, system FROM categories WHERE id = ? AND type = ?')
      .get(id, type);
    if (!existing) return false;

    if (existing.system) {
      throw new Error('Системную категорию нельзя удалить');
    }

    const res = this.db
      .prepare('DELETE FROM categories WHERE id = ? AND type = ?')
      .run(id, type);
    return res.changes > 0;
  }

  // --- Settings ---

  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      currency: map.currency || DEFAULT_SETTINGS.currency,
      theme: map.theme === 'dark' ? 'dark' : 'light'
    };
  }

  updateSettings(updates) {
    const current = this.getSettings();
    const next = {
      currency:
        updates.currency !== undefined && String(updates.currency).trim()
          ? String(updates.currency).trim()
          : current.currency,
      theme:
        updates.theme !== undefined
          ? updates.theme === 'dark'
            ? 'dark'
            : 'light'
          : current.theme
    };

    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    upsert.run('currency', next.currency);
    upsert.run('theme', next.theme);

    return next;
  }

  // --- Import / Reset ---

  importAll(data) {
    if (!data || !Array.isArray(data.transactions) || !data.categories || !data.settings) {
      throw new Error('Неверный формат данных для импорта');
    }

    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM transactions; DELETE FROM categories; DELETE FROM settings;');

      const insertCat = this.db.prepare(
        'INSERT INTO categories (id, type, name, icon, system) VALUES (?, ?, ?, ?, ?)'
      );
      for (const type of ['expense', 'income']) {
        const list = Array.isArray(data.categories[type]) ? data.categories[type] : [];
        for (const cat of list) {
          insertCat.run(
            String(cat.id),
            type,
            String(cat.name),
            String(cat.icon || '📦'),
            cat.system ? 1 : 0
          );
        }
      }

      const insertTx = this.db.prepare(
        'INSERT INTO transactions (id, type, category_id, amount, description, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const tx of data.transactions) {
        insertTx.run(
          String(tx.id),
          tx.type === 'income' ? 'income' : 'expense',
          String(tx.categoryId),
          Math.round(Number(tx.amount) * 100) / 100,
          String(tx.description || '').trim(),
          String(tx.date),
          Number.isFinite(tx.createdAt) ? tx.createdAt : Date.now()
        );
      }

      const upsertSetting = this.db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?)'
      );
      upsertSetting.run('currency', data.settings.currency || DEFAULT_SETTINGS.currency);
      upsertSetting.run('theme', data.settings.theme === 'dark' ? 'dark' : 'light');

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return this.getState();
  }

  resetAll() {
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM transactions; DELETE FROM categories; DELETE FROM settings;');
      this.seedDefaults();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.getState();
  }

  close() {
    this.db.close();
  }
}
