
import { useEffect, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ShieldAlert,
  ShieldCheck,
  LoaderCircle
} from "lucide-react";

const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const OBJECT_MODEL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite";
const WASM =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

/**
 * Local-first interview integrity monitor.
 * Camera frames are processed in the browser.
 * No video is recorded or uploaded.
 * Detection signals are approximate and are not proof of misconduct.
 */
export default function InterviewIntegrityMonitor({
  onTerminated,
  onWarning,
  onReady
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const faceRef = useRef(null);
  const objectRef = useRef(null);
  const rafRef = useRef(0);

  const eventTimesRef = useRef({});
  const terminatedRef = useRef(false);

  const onTerminatedRef = useRef(onTerminated);
  const onWarningRef = useRef(onWarning);
  const onReadyRef = useRef(onReady);

  onTerminatedRef.current = onTerminated;
  onWarningRef.current = onWarning;
  onReadyRef.current = onReady;

  const [status, setStatus] = useState("starting");
  const [message, setMessage] = useState(
    "Starting local camera checks…"
  );
  const [warning, setWarning] = useState("");
  const [expanded, setExpanded] = useState(true);

  const [position, setPosition] = useState({
    x: null,
    y: 18
  });

  const dragRef = useRef(null);

  const [phoneStatus, setPhoneStatus] = useState(
    "Loading phone detection…"
  );

  const [microphoneStatus, setMicrophoneStatus] = useState(
    "Microphone check starting…"
  );

  useEffect(() => {
    let active = true;

    // Send each warning to the parent.
    // The backend should decide whether the interview is terminated.
    const report = (key, text) => {
      const now = Date.now();

      // Prevent duplicate warnings for the same event within 8 seconds.
      if (now - (eventTimesRef.current[key] || 0) < 8000) {
        return;
      }

      eventTimesRef.current[key] = now;
      setWarning(text);

      onWarningRef.current?.({
        type: key,
        message: text,
        timestamp: new Date().toISOString()
      });
    };

    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error(
            "Camera access requires HTTPS or localhost."
          );
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 }
          },
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });

        if (!active) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }

        streamRef.current = stream;

        const audioTrack = stream.getAudioTracks()[0];
        const cameraTrack = stream.getVideoTracks()[0];

        if (!audioTrack) {
          throw new Error(
            "A working microphone is required for this interview."
          );
        }

        if (!cameraTrack) {
          throw new Error(
            "A working camera is required for this interview."
          );
        }

        setMicrophoneStatus("Microphone active");

        audioTrack.addEventListener("mute", () => {
          setMicrophoneStatus("Microphone muted");

          report(
            "MICROPHONE_MUTED",
            "Your microphone became muted. Restore microphone access."
          );
        });

        audioTrack.addEventListener("ended", () => {
          if (!active) return;

          setMicrophoneStatus("Microphone disconnected");

          report(
            "MICROPHONE_DISCONNECTED",
            "Your microphone disconnected during the interview."
          );

          onTerminatedRef.current?.({
            reason: "MICROPHONE_DISCONNECTED"
          });
        });

        audioTrack.addEventListener("unmute", () => {
          setMicrophoneStatus("Microphone active");
        });

        // Detect camera disconnection.
        cameraTrack.addEventListener("ended", () => {
          if (!active) return;

          setStatus("error");
          setMessage(
            "Camera disconnected. Reconnect your camera."
          );

          report(
            "CAMERA_DISCONNECTED",
            "Your camera disconnected during the interview."
          );
        });

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        setStatus("loading");
        setMessage(
          "Camera active. Loading local face and phone checks…"
        );

        // Load MediaPipe.
        const vision = await import(
          /* @vite-ignore */ "https://esm.sh/@mediapipe/tasks-vision@0.10.14"
        );

        const fileset =
          await vision.FilesetResolver.forVisionTasks(WASM);

        const face =
          await vision.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: FACE_MODEL,
              delegate: "CPU"
            },
            runningMode: "VIDEO",
            numFaces: 2
          });

        if (!active) {
          face.close();
          return;
        }

        faceRef.current = face;

        // Phone detection is optional.
        try {
          objectRef.current =
            await vision.ObjectDetector.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: OBJECT_MODEL,
                delegate: "CPU"
              },
              runningMode: "VIDEO",
              scoreThreshold: 0.35,
              maxResults: 20
            });

          setPhoneStatus("Phone-object detection active");
        } catch (error) {
          console.warn("Phone detection unavailable:", error);

          setPhoneStatus(
            "Phone detection unavailable — other checks remain active"
          );
        }

        if (!active) return;

        setStatus("monitoring");
        setMessage(
          "Camera and local attention checks are active."
        );

        onReadyRef.current?.();

        // Detection timers.
        let faceMissingAt = 0;
        let gazeAwayAt = 0;
        let lookingDownAt = 0;
        let phoneAt = 0;
        let multiFaceAt = 0;

        let lastPhoneCheck = 0;

        const detect = () => {
          if (
            !active ||
            terminatedRef.current ||
            !videoRef.current ||
            !faceRef.current
          ) {
            return;
          }

          const video = videoRef.current;

          if (video.readyState >= 2) {
            const now = Date.now();

            const result = faceRef.current.detectForVideo(
              video,
              performance.now()
            );

            const faces = result.faceLandmarks || [];

            // --------------------------------
            // 1. FACE NOT VISIBLE
            // --------------------------------

            if (!faces.length) {
              faceMissingAt ||= now;

              if (now - faceMissingAt > 4000) {
                report(
                  "FACE_NOT_VISIBLE",
                  "Your face has not been visible for several seconds. Please return to the camera."
                );
              }

              gazeAwayAt = 0;
              lookingDownAt = 0;
              multiFaceAt = 0;
            } else {
              faceMissingAt = 0;

              // --------------------------------
              // 2. MULTIPLE FACES
              // --------------------------------

              if (faces.length > 1) {
                multiFaceAt ||= now;

                if (now - multiFaceAt >= 1000) {
                  report(
                    "MULTIPLE_FACES",
                    "More than one face appears to be visible. Please ensure you are alone."
                  );
                }
              } else {
                multiFaceAt = 0;
              }

              const points = faces[0];

              // --------------------------------
              // 3. EYE LANDMARKS
              // --------------------------------

              const leftIris = points[468];
              const rightIris = points[473];

              const leftOuter = points[33];
              const leftInner = points[133];

              const rightInner = points[362];
              const rightOuter = points[263];

              const leftRatio =
                leftIris && leftOuter && leftInner
                  ? Math.abs(leftIris.x - leftOuter.x) /
                    Math.max(
                      0.001,
                      Math.abs(leftInner.x - leftOuter.x)
                    )
                  : 0.5;

              const rightRatio =
                rightIris && rightInner && rightOuter
                  ? Math.abs(rightIris.x - rightInner.x) /
                    Math.max(
                      0.001,
                      Math.abs(rightOuter.x - rightInner.x)
                    )
                  : 0.5;

              // --------------------------------
              // 4. DOWNWARD GAZE DETECTION
              // --------------------------------

              const upperLeft = points[159];
              const lowerLeft = points[145];

              const upperRight = points[386];
              const lowerRight = points[374];

              const verticalLeft =
                leftIris && upperLeft && lowerLeft
                  ? (leftIris.y - upperLeft.y) /
                    Math.max(
                      0.001,
                      lowerLeft.y - upperLeft.y
                    )
                  : 0.5;

              const verticalRight =
                rightIris && upperRight && lowerRight
                  ? (rightIris.y - upperRight.y) /
                    Math.max(
                      0.001,
                      lowerRight.y - upperRight.y
                    )
                  : 0.5;

              const verticalAverage =
                (verticalLeft + verticalRight) / 2;

              // Higher ratio means the iris is closer to
              // the lower eyelid in this approximate model.
              const lookingDown = verticalAverage > 0.72;

              if (lookingDown) {
                lookingDownAt ||= now;

                if (now - lookingDownAt >= 3500) {
                  report(
                    "LOOKING_DOWN",
                    "You appear to be looking down for an extended period. Please look toward the screen."
                  );
                }
              } else {
                lookingDownAt = 0;
              }

              // --------------------------------
              // 5. SIDEWAYS GAZE / HEAD TURN
              // --------------------------------

              const xs = points.map(p => p.x);
              const nose = points[1];

              const headRatio = nose
                ? (nose.x - Math.min(...xs)) /
                  Math.max(
                    0.001,
                    Math.max(...xs) - Math.min(...xs)
                  )
                : 0.5;

              const horizontalAverage =
                (leftRatio + rightRatio) / 2;

              const lookingAway =
                horizontalAverage < 0.18 ||
                horizontalAverage > 0.82 ||
                headRatio < 0.27 ||
                headRatio > 0.73;

              if (lookingAway) {
                gazeAwayAt ||= now;

                if (now - gazeAwayAt >= 5000) {
                  report(
                    "GAZE_AWAY",
                    "Your face appears turned away from the screen. Please look toward the interviewer."
                  );
                }
              } else {
                gazeAwayAt = 0;
              }
            }

            // --------------------------------
            // 6. PHONE DETECTION
            // --------------------------------

            if (
              objectRef.current &&
              now - lastPhoneCheck > 700
            ) {
              lastPhoneCheck = now;

              try {
                const detections =
                  objectRef.current.detectForVideo(
                    video,
                    performance.now()
                  ).detections || [];

                const scores = detections.flatMap(d =>
                  (d.categories || [])
                    .filter(c =>
                      /cell phone|mobile phone|smartphone|phone/i.test(
                        c.categoryName || ""
                      )
                    )
                    .map(c => c.score || 0)
                );

                const found = scores.some(score => score >= 0.35);

                if (found) {
                  phoneAt ||= now;

                  if (now - phoneAt >= 1800) {
                    report(
                      "PHONE_DETECTED",
                      "A possible phone was detected in the camera frame. Automated detection can be incorrect."
                    );
                  }
                } else {
                  phoneAt = 0;
                }
              } catch (error) {
                console.warn("Phone detection frame error:", error);
              }
            }
          }

          rafRef.current = requestAnimationFrame(detect);
        };

        rafRef.current = requestAnimationFrame(detect);

      } catch (error) {
        if (!active) return;

        console.error("Integrity monitor error:", error);

        setStatus("error");

        setMessage(
          error?.name === "NotAllowedError"
            ? "Camera permission denied. Allow camera access in browser settings."
            : error?.message ||
              "Camera monitoring could not start."
        );

        onTerminatedRef.current?.({
          reason: "CAMERA_MONITOR_UNAVAILABLE"
        });
      }
    };

    start();

    return () => {
      active = false;

      cancelAnimationFrame(rafRef.current);

      faceRef.current?.close?.();
      objectRef.current?.close?.();

      streamRef.current
        ?.getTracks()
        .forEach(track => track.stop());
    };
  }, []);

  // --------------------------------
  // DRAG CAMERA MONITOR
  // --------------------------------

  const beginDrag = event => {
    if (event.target.closest("button")) return;

    const rect =
      event.currentTarget.parentElement.getBoundingClientRect();

    dragRef.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      left: rect.left,
      top: rect.top
    };

    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveDrag = event => {
    if (!dragRef.current) return;

    const nextLeft = Math.max(
      8,
      Math.min(
        window.innerWidth - 300,
        dragRef.current.left +
          event.clientX -
          dragRef.current.pointerX
      )
    );

    const nextTop = Math.max(
      8,
      Math.min(
        window.innerHeight - 100,
        dragRef.current.top +
          event.clientY -
          dragRef.current.pointerY
      )
    );

    setPosition({
      x: nextLeft,
      y: nextTop
    });
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  // --------------------------------
  // UI
  // --------------------------------

  return (
    <aside
      className={`sa-integrity-widget ${
        expanded ? "expanded" : "collapsed"
      }`}
      style={
        position.x == null
          ? undefined
          : {
              left: position.x,
              top: position.y,
              right: "auto",
              bottom: "auto"
            }
      }
    >
      <div
        className="sa-integrity-head"
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        title="Drag to move camera monitor"
      >
        <span>
          {status === "monitoring" ? (
            <ShieldCheck size={17} />
          ) : status === "error" ? (
            <CameraOff size={17} />
          ) : (
            <Camera size={17} />
          )}
        </span>

        <strong>Interview integrity</strong>

        <small className={status}>
          {status === "monitoring"
            ? "ACTIVE"
            : status.toUpperCase()}
        </small>

        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? "Hide" : "Show"}
        </button>
      </div>

      <div className="sa-integrity-video-wrap">
        <video
          ref={videoRef}
          muted
          playsInline
          className="sa-integrity-video"
        />

        {status === "starting" || status === "loading" ? (
          <div className="sa-integrity-placeholder">
            <LoaderCircle className="sa-spin" size={18} />
          </div>
        ) : null}
      </div>

      {expanded && (
        <div className="sa-integrity-details">
          <p>{message}</p>

          <small>{microphoneStatus}</small>
          <small>{phoneStatus}</small>

          {warning && (
            <div
              role="status"
              className="sa-integrity-warning"
            >
              <ShieldAlert size={15} />
              {warning}
            </div>
          )}

          <small className="sa-integrity-privacy">
            Local camera processing only. No video is
            recorded or uploaded. Face, gaze and phone
            detection are approximate and can produce
            false positives.
          </small>
        </div>
      )}
    </aside>
  );
}
