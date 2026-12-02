import { beforeEach, describe, expect, it } from 'vitest';
import { call, makeReq, prisma, resetDb, seedShop, tokenFor, Seed } from './helpers';
import * as customers from '@/app/api/customers/route';
import * as sales from '@/app/api/sales/route';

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

  it('associates a selected customer with a sale and persists edited details', async () => {
    const response = await call(
      sales.POST,
      makeReq('/api/sales', {
        method: 'POST',
        token: tokenFor(A.cashier),
        body: {
          customerId: A.customer.id,
          customer: {
            name: 'Updated Customer',
            phone: A.customer.phone,
            address: 'Updated Market Road',
          },
          saleType: 'RETAIL',
          items: [{ medicineId: A.medicine.id, batchId: A.batch.id, quantity: 1, rate: 90, discount: 0 }],
          paymentMode: 'CASH',
        },
      })
    );
    expect(response.status).toBe(201);
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: A.customer.id } });
    expect(customer.name).toBe('Updated Customer');
    expect(customer.address).toBe('Updated Market Road');
    const createdSale = await prisma.sale.findFirstOrThrow({ where: { shopId: A.shop.id, invoiceNumber: response.json.data.invoiceNumber } });
    expect(createdSale.customerId).toBe(A.customer.id);
  });

  it('rejects archived or cross-shop customer IDs during checkout', async () => {
    await prisma.customer.update({ where: { id: A.customer.id }, data: { deletedAt: new Date() } });
    const archived = await call(
      sales.POST,
      makeReq('/api/sales', {
        method: 'POST',
        token: tokenFor(A.cashier),
        body: {
          customerId: A.customer.id,
          customer: { name: A.customer.name },
          saleType: 'RETAIL',
          items: [{ medicineId: A.medicine.id, batchId: A.batch.id, quantity: 1, rate: 90, discount: 0 }],
          paymentMode: 'CASH',
        },
      })
    );
    expect(archived.status).toBe(404);

    const foreign = await call(
      sales.POST,
      makeReq('/api/sales', {
        method: 'POST',
        token: tokenFor(A.cashier),
        body: {
          customerId: B.customer.id,
          customer: { name: B.customer.name },
          saleType: 'RETAIL',
          items: [{ medicineId: A.medicine.id, batchId: A.batch.id, quantity: 1, rate: 90, discount: 0 }],
          paymentMode: 'CASH',
        },
      })
    );
    expect(foreign.status).toBe(404);
  });

  it('does not let a cashier archive customers and does not cross shop boundaries', async () => {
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
