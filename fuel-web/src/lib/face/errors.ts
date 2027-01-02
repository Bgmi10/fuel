export class FaceError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const poor = (message: string) => new FaceError("POOR_QUALITY", 422, message);

export const errors = {
  consent: () => new FaceError("CONSENT_REQUIRED", 400, "Please give consent before registering your face."),
  fileType: () => new FaceError("INVALID_FILE", 415, "Please capture a JPEG photo using the camera."),
  tooLarge: () => new FaceError("TOO_LARGE", 413, "The photo is too large. Please retake it."),
  notAllowed: () => new FaceError("NOT_ALLOWED", 403, "Your account cannot register a face. Please contact the front desk."),
  busy: () => new FaceError("IN_PROGRESS", 409, "A request is already in progress. Please wait a moment."),
  enrolled: () => new FaceError("ALREADY_ENROLLED", 409, "Your face is already registered."),
  deleting: () => new FaceError("DELETION_PENDING", 409, "Your previous face data is still being deleted. Please try again later."),
  noFace: () => new FaceError("NO_FACE", 422, "We couldn't find a face. Look at the camera and try again."),
  manyFaces: () => new FaceError("MULTIPLE_FACES", 422, "More than one face is visible. Make sure only you are in the frame."),
  poor,
};
