import "server-only";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

export const faceConfig = () => ({
  region: process.env.REKOGNITION_REGION || "ap-south-1",
  collectionId: required("REKOGNITION_COLLECTION_ID"),
  // Same variables as app/api/upload/route.ts
  s3Region: required("S3_REGION"),
  bucket: required("S3_BUCKET_NAME"),
  // Same keys as the upload route. If unset, the SDK uses the EC2 IAM role.
  credentials:
    process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
      ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY }
      : undefined,
});
