import { computeListingPricing } from './listing.service.js'

/**
 * Active, paid (or free), non-expired enrollments for a student.
 * Callers must pass Firebase UID from req.authUid — never a client-supplied id.
 */
export async function getEligibleStudentEnrollments(database, studentUid) {
  const enrollments = await database.collection('studentEnrollments')
    .find({ studentUid, status: 'active' })
    .sort({ createdAt: -1 })
    .toArray()

  // Filter out expired subscription enrollments (lifetime courses have billingExpiresAt: null)
  const activeEnrollments = enrollments.filter((enrollment) => {
    if (enrollment.paymentType === 'ONE_TIME' || !enrollment.billingExpiresAt) return true
    return new Date(enrollment.billingExpiresAt).getTime() > Date.now()
  })
  if (!activeEnrollments.length) return []

  const listingIds = activeEnrollments.map((enrollment) => enrollment.listingId)
  const [listings, paidPayments] = await Promise.all([
    database.collection('listings').find(
      { _id: { $in: listingIds } },
      { projection: { fee: 1, monthlyTuitionFee: 1, admissionFee: 1, pricingType: 1 } },
    ).toArray(),
    database.collection('studentPayments').find({
      studentUid,
      listingId: { $in: listingIds },
      status: 'paid',
    }, { projection: { listingId: 1, status: 1 } }).toArray(),
  ])

  const listingsById = new Map(listings.map((listing) => [String(listing._id), listing]))
  const paidListingIds = new Set(paidPayments.map((p) => String(p.listingId)))

  return activeEnrollments.filter((enrollment) => {
    const listingIdStr = String(enrollment.listingId)
    const currentListing = listingsById.get(listingIdStr)
    const pricing = computeListingPricing(currentListing || { fee: Number(enrollment.fee) || 0 })

    if (pricing.initialPaymentTotal <= 0) return true

    if (enrollment.status !== 'active' || enrollment.paymentStatus === 'refunded') return false

    const isPaidInEnrollment = (enrollment.paymentStatus === 'paid' ||
      enrollment.paymentStatus === 'test_paid') &&
      (enrollment.admissionPaid || enrollment.tuitionPaid)
    return isPaidInEnrollment || paidListingIds.has(listingIdStr)
  })
}
