import type { Document } from 'mongodb';
import type { MongoCollection, MongoCollectionList } from '@ologicdb/shared';
import type { DocumentAccess } from '../types';
import type { Run } from './client';

const UNAUTHORIZED = 13;

const toCollection = (info: Document): MongoCollection => {
  const options = (info.options ?? {}) as { viewOn?: string; capped?: boolean };
  return {
    name: info.name as string,
    type: info.type as string,
    ...(options.viewOn ? { options: { viewOn: options.viewOn } } : {}),
    ...(options.capped ? { capped: true } : {}),
  };
};

export function mongoTree(run: Run): DocumentAccess {
  return {
    collections: (database) =>
      run(async (c): Promise<MongoCollectionList> => {
        const db = c.db(database);
        try {
          // Sans `nameOnly` : la source des vues est dans leurs options.
          return { collections: (await db.listCollections().toArray()).map(toCollection), restricted: false };
        } catch (err) {
          if ((err as { code?: number }).code !== UNAUTHORIZED) throw err;
          // Compte limité à certaines collections : le serveur ne donne alors que les noms.
          const list = await db.listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
          return { collections: list.map(toCollection), restricted: true };
        }
      }),
  };
}
