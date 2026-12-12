export interface DashboardRecord {
  confidence_score: number;
  verification_status: string;
  created_at: string;
}

export const calculateDashboardMetrics = (records: DashboardRecord[], now = new Date()) => {
  const oneDayAgo = now.getTime() - 24 * 60 * 60 * 1000;

  return {
    sampleSize: records.length,
    pendingVerification: records.filter(record => record.verification_status === 'pending').length,
    averageConfidence: records.length > 0
      ? records.reduce((sum, record) => sum + (record.confidence_score || 0), 0) / records.length
      : 0,
    recentClassifications: records.filter(
      record => new Date(record.created_at).getTime() > oneDayAgo
    ).length,
  };
};
