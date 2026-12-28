import { describe, expect, it } from 'vitest';
import { buildUri, emptyUriForm, parseUri, previewUri } from '../src/mongoUri';

describe('URI MongoDB ↔ formulaire', () => {
  it('fait l’aller-retour sans perte', () => {
    for (const uri of [
      'mongodb://localhost:27017',
      'mongodb+srv://ana:s%40cret%2F@cluster.example.net/ventes?w=majority&retryWrites=true&appName=OlogicDB',
      'mongodb://h1:27017,h2:27018,h3/?replicaSet=rs0&readPreference=secondaryPreferred&compressors=zstd,zlib',
      'mongodb://h/?authMechanism=MONGODB-X509&tls=true&tlsAllowInvalidCertificates=true&directConnection=false',
    ]) {
      expect(buildUri(parseUri(uri)!)).toBe(uri);
    }
    expect(parseUri('mongodb://ana:s%40cret@h/?authsource=admin')).toMatchObject({ password: 's@cret', options: { authSource: 'admin' } });
  });

  it('laisse en saisie brute ce qu’il perdrait', () => {
    for (const uri of [
      'mongodb://h/?tlsCAFile=/etc/ca.pem', 'mongodb://h/?tls=oui', 'mongodb://h/?w=1&w=2', 'mongodb://h/#x', 'mongodb://a:b@c@h',
      'mongodb://h/?authMechanism=MONGODB-AWS', 'postgres://h', 'mongodb://%zz@h',
    ]) {
      expect(parseUri(uri)).toBeNull();
    }
  });

  it('ne montre jamais le mot de passe', () => {
    const form = { ...emptyUriForm(), username: 'ana', password: 'p@ss:word' };
    expect(previewUri(form)).toBe('mongodb://ana:***@localhost:27017');
    expect(previewUri({ ...form, password: '' })).toBe('mongodb://ana@localhost:27017');
  });
});
