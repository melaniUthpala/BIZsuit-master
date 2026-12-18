import { responseItem, responseItems } from '../response';

describe('Cloudflare response envelope adapters', () => {
  it('unwraps list envelopes used by Kitchen and Tables', () => {
    expect(responseItems<{ id: string }>({ success: true, items: [{ id: 'a' }] }, 'GET /tables')).toEqual([{ id: 'a' }]);
  });

  it('unwraps create envelopes', () => {
    expect(responseItem<{ id: string }>({ success: true, item: { id: 'table-1' } }, 'POST /tables')).toEqual({ id: 'table-1' });
  });

  it('rejects malformed list envelopes instead of allowing a later screen crash', () => {
    expect(() => responseItems([], 'GET /kitchen/tickets')).toThrow('invalid response envelope');
    expect(() => responseItems({ success: true }, 'GET /kitchen/tickets')).toThrow('missing its items array');
  });

  it('rejects malformed item envelopes', () => {
    expect(() => responseItem({ success: true }, 'POST /tables')).toThrow('missing its item object');
  });
});
