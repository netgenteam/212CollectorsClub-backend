import { assertBoxPair } from './box-opening.js';

describe('Opening a booster box', () => {
  const box = {
    id: 'box',
    productType: 'BOOSTER_BOX',
    franchise: 'OTHER',
  } as const;
  const pack = {
    id: 'pack',
    productType: 'BOOSTER_PACK',
    franchise: 'OTHER',
  } as const;
  const game = {
    dimension: 'FRANCHISE',
    id: 'riftbound',
    slug: 'franchise-riftbound',
  };
  const sameGame = [
    { ...game, productId: box.id },
    { ...game, productId: pack.id },
  ];

  it('accepts products assigned to the same custom franchise', async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue(sameGame) };
    await expect(
      assertBoxPair(tx as never, box, pack),
    ).resolves.toBeUndefined();
  });

  it.each([
    { tags: [] },
    { tags: [sameGame[0], { ...sameGame[1], id: 'different' }] },
    {
      tags: [
        ...sameGame,
        {
          productId: box.id,
          dimension: 'SEALED_FORMAT',
          slug: 'format-elite-trainer-box',
        },
      ],
    },
  ])(
    'rejects ambiguous games or a more specific box format ($tags)',
    async ({ tags }) => {
      const tx = { $queryRaw: vi.fn().mockResolvedValue(tags) };
      await expect(assertBoxPair(tx as never, box, pack)).rejects.toMatchObject(
        {
          response: { errorCode: 'INVALID_BOX_PAIR' },
        },
      );
    },
  );
});
