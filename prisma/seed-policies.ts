import 'dotenv/config'
import { getPrisma } from '../lib/prisma'

async function main() {
  const prisma = getPrisma()

  const categories = await prisma.serviceCategory.findMany()
  
  for (const category of categories) {
    const existingPolicy = await prisma.servicePolicy.findUnique({
      where: { categoryId: category.id }
    })
    
    if (!existingPolicy) {
      await prisma.servicePolicy.create({
        data: {
          categoryId: category.id,
          depositPct: 20,
          cancelWindowHours: 24,
          cancelRefundPct: 100,
          lateCancelWindowHours: 2,
          lateCancelRefundPct: 50,
          noShowRefundPct: 0,
          providerNoShowRefundPct: 100,
          lateArrivalMins: 15,
          rescheduleWindowHours: 24,
        }
      })
      console.log(`Created default policy for category: ${category.name}`)
    } else {
      console.log(`Policy already exists for category: ${category.name}`)
    }
  }
  
  console.log('Default policies seeded successfully')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await getPrisma().$disconnect()
  })