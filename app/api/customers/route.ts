import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyAuth } from '@/lib/auth';
import { staffOnlyResponse } from '@/middleware/auth';
import { z, ZodError } from 'zod';
import { CreateCustomerSchema, UpdateCustomerSchema } from '@/lib/schemas';

const BillingCustomerSchema = z.strictObject({
  name: z.string().trim().min(2, 'Customer name is required').max(120),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(500).optional().default(''),
  gstin: z.string().trim().max(20).optional().default(''),
  drugLicense: z.string().trim().max(80).optional().default(''),
  pan: z.string().trim().max(10).optional().default(''),
});

/**
 * GET /api/customers
 * Staff can list the active customer directory. Billing users can perform a
 * narrowly scoped search only; they cannot enumerate the whole directory.
 */
export async function GET(req: NextRequest) {
  try {
    const { user } = await verifyAuth(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const query = (searchParams.get('q') || '').trim();
    const isSearch = searchParams.has('q');

    if (user.role === 'CASHIER' && (!isSearch || query.length < 2)) {
      return NextResponse.json({ success: false, error: 'Customer search query must contain at least 2 characters' }, { status: 400 });
    }
    if (user.role === 'CASHIER' || isSearch) {
      if (!['ADMIN', 'MANAGER', 'CASHIER'].includes(user.role)) {
        return NextResponse.json({ success: false, error: 'Forbidden - Insufficient permissions' }, { status: 403 });
      }
      const limit = Math.min(Math.max(Number.parseInt(searchParams.get('limit') || '8', 10) || 8, 1), 10);
      const customers = await prisma.customer.findMany({
        where: {
          shopId: user.shopId,
          deletedAt: null,
          OR: [
            { name: { contains: query, mode: 'insensitive' } },
            { phone: { contains: query } },
          ],
        },
        select: {
          id: true,
          name: true,
          phone: true,
          address: true,
          gstin: true,
          drugLicense: true,
          pan: true,
          isWholesale: true,
        },
        orderBy: { name: 'asc' },
        take: limit,
      });
      return NextResponse.json({ success: true, data: customers });
    }

    const notStaff = staffOnlyResponse(user.role);
    if (notStaff) return notStaff;

    const isWholesale = searchParams.get('isWholesale');
    const customers = await prisma.customer.findMany({
      where: {
        shopId: user.shopId,
        deletedAt: null,
        ...(isWholesale !== null ? { isWholesale: isWholesale === 'true' } : {}),
      },
      orderBy: { name: 'asc' },
    });

    return NextResponse.json({ success: true, data: customers });
  } catch (error: any) {
    console.error('Failed to fetch customers:', error);
    return NextResponse.json({ success: false, error: 'Failed to load customers' }, { status: 500 });
  }
}

/**
 * POST /api/customers
 * Staff create full customer records; billing can save a customer using the
 * restricted billingMode payload without receiving directory-wide access.
 */
export async function POST(req: NextRequest) {
  try {
    const { user } = await verifyAuth(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    if (body?.billingMode === true) {
      if (!['ADMIN', 'MANAGER', 'CASHIER'].includes(user.role)) {
        return NextResponse.json({ success: false, error: 'Forbidden - Insufficient permissions' }, { status: 403 });
      }
      const { billingMode: _billingMode, customerId, ...customerInput } = body;
      const validated = BillingCustomerSchema.parse(customerInput);
      const existing = customerId
        ? await prisma.customer.findFirst({ where: { id: customerId, shopId: user.shopId, deletedAt: null } })
        : validated.phone
          ? await prisma.customer.findFirst({ where: { shopId: user.shopId, phone: validated.phone, deletedAt: null } })
          : null;
      if (customerId && !existing) {
        return NextResponse.json({ success: false, error: 'Selected customer was not found or is no longer active.' }, { status: 404 });
      }

      const data = {
        name: validated.name,
        phone: validated.phone || existing?.phone || '',
        address: validated.address || existing?.address || '',
        gstin: validated.gstin || existing?.gstin || '',
        drugLicense: validated.drugLicense || existing?.drugLicense || '',
        pan: validated.pan || existing?.pan || '',
      };

      const customer = existing
        ? await prisma.customer.update({ where: { id: existing.id }, data })
        : await prisma.customer.create({ data: { ...data, shopId: user.shopId } });

      return NextResponse.json({ success: true, data: customer });
    }

    const notStaff = staffOnlyResponse(user.role);
    if (notStaff) return notStaff;

    const validatedData = CreateCustomerSchema.parse(body);
    const customer = await prisma.customer.create({
      data: {
        ...validatedData,
        shopId: user.shopId,
      },
    });

    return NextResponse.json({ success: true, data: customer });
  } catch (error: any) {
    if (error instanceof ZodError) {
      return NextResponse.json({ success: false, error: error.issues.map((i) => i.message).join(', ') }, { status: 400 });
    }
    console.error('Save customer error:', error);
    return NextResponse.json({ success: false, error: 'Failed to save customer' }, { status: 500 });
  }
}

/**
 * PATCH /api/customers
 * Update customer details
 */
export async function PATCH(req: NextRequest) {
  try {
    const { user } = await verifyAuth(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const notStaff = staffOnlyResponse(user.role);
    if (notStaff) return notStaff;

    const body = await req.json();
    const { id, ...data } = body;
    if (!id) {
      return NextResponse.json({ success: false, error: 'Customer ID required' }, { status: 400 });
    }

    const validatedData = UpdateCustomerSchema.parse(data);
    const existing = await prisma.customer.findFirst({
      where: { id, shopId: user.shopId, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: 'Customer not found' }, { status: 404 });
    }

    const customer = await prisma.customer.update({
      where: { id: existing.id },
      data: validatedData,
    });
    return NextResponse.json({ success: true, data: customer });
  } catch (error: any) {
    if (error instanceof ZodError) {
      return NextResponse.json({ success: false, error: error.issues.map((i) => i.message).join(', ') }, { status: 400 });
    }
    console.error('Save customer error:', error);
    return NextResponse.json({ success: false, error: 'Failed to save customer' }, { status: 500 });
  }
}

/**
 * DELETE /api/customers?id=...
 * Archive the customer instead of deleting it so historical invoices retain
 * their customer relation and identifying information.
 */
export async function DELETE(req: NextRequest) {
  try {
    const { user } = await verifyAuth(req);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const notStaff = staffOnlyResponse(user.role);
    if (notStaff) return notStaff;

    const id = new URL(req.url).searchParams.get('id');
    if (!id) {
      return NextResponse.json({ success: false, error: 'Customer ID required' }, { status: 400 });
    }

    const result = await prisma.customer.updateMany({
      where: { id, shopId: user.shopId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (result.count === 0) {
      return NextResponse.json({ success: false, error: 'Customer not found or already archived' }, { status: 404 });
    }

    return NextResponse.json({ success: true, message: 'Customer archived successfully' });
  } catch (error) {
    console.error('Archive customer error:', error);
    return NextResponse.json({ success: false, error: 'Failed to archive customer' }, { status: 500 });
  }
}
