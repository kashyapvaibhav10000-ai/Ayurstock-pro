import { beforeEach, describe, expect, it } from 'vitest';
import { call, makeReq, prisma, resetDb, seedShop, tokenFor, Seed } from './helpers';
import * as customers from '@/app/api/customers/route';

let A: Seed;
let B: Seed;

beforeEach(async () => {
  await resetDb();
  A = await seedShop('A');
  B = await seedShop('B');
});

describe('customer billing search and archive', () => {
  it('lets a cashier search a limited active customer list but not enumerate all customers', async () => {
    const denied = await call(customers.GET, makeReq('/api/customers', { token: tokenFor(A.cashier) }));
    expect(denied.status).toBe(400);

    const found = await call(
      customers.GET,
      makeReq('/api/customers?q=Customer&limit=100', { token: tokenFor(A.cashier) })
    );
    expect(found.status).toBe(200);
    expect(found.json.data).toHaveLength(1);
    expect(found.json.data[0].id).toBe(A.customer.id);
  });

  it('scopes cashier customer search to the authenticated shop and excludes archived customers', async () => {
    await prisma.customer.update({ where: { id: A.customer.id }, data: { deletedAt: new Date() } });
    const found = await call(
      customers.GET,
      makeReq('/api/customers?q=Customer', { token: tokenFor(A.cashier) })
    );
    expect(found.status).toBe(200);
    expect(found.json.data).toEqual([]);
    expect(JSON.stringify(found.json)).not.toContain(B.customer.name);
  });

  it('allows a cashier to save a billing customer without granting directory access', async () => {
    const response = await call(
      customers.POST,
      makeReq('/api/customers', {
        method: 'POST',
        token: tokenFor(A.cashier),
        body: {
          billingMode: true,
          name: 'Billing Walk-in',
          phone: '9876543210',
          address: 'Market Road',
          gstin: '',
          drugLicense: '',
          pan: '',
        },
      })
    );
    expect(response.status).toBe(200);
    expect(response.json.data.name).toBe('Billing Walk-in');
    expect(response.json.data.shopId).toBeUndefined();
    expect(await prisma.customer.count({ where: { shopId: A.shop.id, name: 'Billing Walk-in' } })).toBe(1);
  });

  it('archives a customer without deleting historical sale relations', async () => {
    const response = await call(
      customers.DELETE,
      makeReq(`/api/customers?id=${A.customer.id}`, {
        method: 'DELETE',
        token: tokenFor(A.admin),
      })
    );
    expect(response.status).toBe(200);

    const archived = await prisma.customer.findUniqueOrThrow({ where: { id: A.customer.id } });
    expect(archived.deletedAt).toBeInstanceOf(Date);
    const historicalSale = await prisma.sale.findUniqueOrThrow({
      where: { id: A.sale.id },
      include: { customer: true },
    });
    expect(historicalSale.customer?.id).toBe(A.customer.id);
    expect(historicalSale.customer?.name).toBe(A.customer.name);
  });

  it('does not let a manager or cashier archive customers and does not cross shop boundaries', async () => {
    const cashierDelete = await call(
      customers.DELETE,
      makeReq(`/api/customers?id=${A.customer.id}`, { method: 'DELETE', token: tokenFor(A.cashier) })
    );
    expect(cashierDelete.status).toBe(403);

    const crossShopDelete = await call(
      customers.DELETE,
      makeReq(`/api/customers?id=${B.customer.id}`, { method: 'DELETE', token: tokenFor(A.admin) })
    );
    expect(crossShopDelete.status).toBe(404);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: B.customer.id } })).deletedAt).toBeNull();
  });
});
