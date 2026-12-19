/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { readModelKey, getModelClassOps } from '../database/ModelState.js';
import { snakeCase } from './Inflector.js';

function tryGetKey(target) {
  if (!target || typeof target.getKey !== 'function') return null;
  const ops = getModelClassOps(target.constructor);
  if (ops?.hasInstanceRecord && !ops.hasInstanceRecord(target)) return null;
  return { value: target.getKey() };
}

export function resolveModelKey(model) {
  if (model === null || model === undefined) return null;
  if (typeof model !== 'object') return model;
  const fromGetter = tryGetKey(model);
  if (fromGetter) return fromGetter.value;
  const pk = model.constructor?.primaryKey;
  if (Array.isArray(pk)) {
    const keys = {};
    for (let i = 0; i < pk.length; i++) {
      const col = pk[i];
      keys[col] = readModelKey(model, col);
    }
    return keys;
  }
  return (typeof pk === 'string' ? readModelKey(model, pk) : undefined) ?? readModelKey(model, 'id') ?? null;
}

export function resolveForeignKey(ownerModel, candidateFk) {
  if (candidateFk !== undefined && candidateFk !== null) return candidateFk;
  const pk = ownerModel?.primaryKey;
  if (Array.isArray(pk)) return [...pk];
  const base = ownerModel?.name ? snakeCase(ownerModel.name) : 'owner';
  const pkName = typeof pk === 'string' && pk ? pk : 'id';
  return pkName === 'id' ? `${base}_id` : `${base}_${pkName}`;
}

export function resolveRelationKey(primaryKey, foreignKey, candidateKey = 'id') {
  if (candidateKey !== 'id') return candidateKey;
  const isArrayFk = Array.isArray(foreignKey);
  if (Array.isArray(primaryKey)) {
    if (isArrayFk) return primaryKey;
    if (primaryKey.includes(foreignKey)) return foreignKey;
    if (primaryKey.includes('id')) return 'id';
    return primaryKey[0];
  }
  if (typeof primaryKey === 'string') return primaryKey;
  return candidateKey;
}

export function applyRelationConditions(query, source, sourceKeys, targetColumns) {
  if (Array.isArray(sourceKeys) && Array.isArray(targetColumns)) {
    const len = Math.min(sourceKeys.length, targetColumns.length);
    for (let i = 0; i < len; i++) {
      const val = readModelKey(source, sourceKeys[i]);
      if (val !== undefined && val !== null) {
        query.where(targetColumns[i], val);
      }
    }
    return;
  }
  if (typeof sourceKeys === 'string' && typeof targetColumns === 'string') {
    const val = readModelKey(source, sourceKeys);
    if (val !== undefined && val !== null) {
      query.where(targetColumns, val);
    }
  }
}

export function serializeModelId(id) {
  if (id === undefined || id === null) return '';
  if (typeof id === 'object') {
    const fromGetter = tryGetKey(id);
    if (fromGetter) id = fromGetter.value;
    if (typeof id !== 'object' || id === null) return String(id ?? '');
    const sorted = {};
    const keys = Object.keys(id).sort();
    for (let i = 0; i < keys.length; i++) {
      sorted[keys[i]] = id[keys[i]];
    }
    return JSON.stringify(sorted);
  }
  if (typeof id === 'string' && id.startsWith('{') && id.endsWith('}')) {
    try {
      const parsed = JSON.parse(id);
      if (typeof parsed === 'object' && parsed !== null) {
        return serializeModelId(parsed);
      }
    } catch { }
  }
  return String(id);
}

export function extractModelId(model) {
  const k = resolveModelKey(model);
  if (k === null || k === undefined) return null;
  if (typeof k === 'object') return serializeModelId(k);
  return k;
}

function isCompositeKeyObject(obj) {
  const keys = Object.keys(obj);
  return keys.length > 1 && keys.every(k => k === 'id' || k.endsWith('_id') || k.endsWith('Id') || k.endsWith('_key') || k.endsWith('Key'));
}

export function extractTargetId(target) {
  if (target === null || target === undefined) return target;
  if (typeof target !== 'object') return target;
  const fromGetter = tryGetKey(target);
  if (fromGetter) {
    const k = fromGetter.value;
    return typeof k === 'object' && k !== null ? serializeModelId(k) : k;
  }
  if (!target.constructor || target.constructor === Object) {
    const plainId = target.id;
    if (plainId !== undefined && !isCompositeKeyObject(target)) {
      return String(plainId);
    }
    return serializeModelId(target);
  }
  return extractModelId(target);
}

export function resolvePivotId(item, meta) {
  if (typeof item !== 'object' || item === null) return item;
  const fromGetter = tryGetKey(item);
  if (fromGetter) {
    const k = fromGetter.value;
    if (typeof k === 'object' && k !== null) {
      if (meta?.relatedKey && k[meta.relatedKey] !== undefined) return k[meta.relatedKey];
      if (meta?.relatedPivotKey && k[meta.relatedPivotKey] !== undefined) return k[meta.relatedPivotKey];
      return Object.values(k)[0];
    }
    return k;
  }
  if (meta?.relatedKey && item[meta.relatedKey] !== undefined) return item[meta.relatedKey];
  if (meta?.relatedPivotKey && item[meta.relatedPivotKey] !== undefined) return item[meta.relatedPivotKey];
  if (item.id !== undefined) return item.id;
  return Array.isArray(item) ? item : (Object.values(item)[0] ?? item);
}

export function compositeKeySignature(model, columns) {
  if (!model || !Array.isArray(columns)) return null;
  const values = [];
  for (let i = 0; i < columns.length; i++) {
    const val = readModelKey(model, columns[i]);
    if (val === null || val === undefined) return null;
    values.push(String(val));
  }
  return values.join(':::');
}

export function applyCompositeOrWhere(query, models, sourceCols, targetCols) {
  const seen = new Set();
  const validModels = [];
  for (let i = 0; i < models.length; i++) {
    const sig = compositeKeySignature(models[i], sourceCols);
    if (sig && !seen.has(sig)) {
      seen.add(sig);
      validModels.push(models[i]);
    }
  }
  if (validModels.length === 0) return false;
  query.where(q => {
    for (let i = 0; i < validModels.length; i++) {
      const m = validModels[i];
      q.orWhere(sub => {
        for (let j = 0; j < sourceCols.length; j++) {
          sub.where(targetCols[j], readModelKey(m, sourceCols[j]));
        }
      });
    }
  });
  return true;
}