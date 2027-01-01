
import InterviewIntegrityMonitor from "../components/dashboard/InterviewIntegrityMonitor";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle, ArrowRight, CheckCircle2, Headphones,
  LoaderCircle, Maximize2, Mic, ShieldCheck, Sparkles, Volume2
} from "lucide-react";
import {
  completeInterview,
  getInterviewError,
  getInterviewSession,
  submitInterviewAnswer,
  recordIntegrityEvent
} from "../services/interviewService";

const SpeechRecognitionApi = () =>
  typeof window === "undefined"
    ? null
    : window.SpeechRecognition || window.webkitSpeechRecognition || null;

export default function InterviewRoom() {
  const { sessionId } = useParams();
  const navigate = useNavigate();

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [focusReady, setFocusReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    typeof document !== "undefined" && Boolean(document.fullscreenElement)
  );
  const [voiceStarted, setVoiceStarted] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("idle");
  const [transcript, setTranscript] = useState("");
  const [voiceError, setVoiceError] = useState("");
  const [integrityReady, setIntegrityReady] = useState(false);
  const [integrityWarningCount, setIntegrityWarningCount] = useState(0);

  const integrityTerminatedRef = useRef(false);
  const integrityEventTimesRef = useRef({});
  const integrityQueueRef = useRef(Promise.resolve());

  const recognitionRef = useRef(null);
  const shouldListenRef = useRef(false);
  const pendingSubmitRef = useRef(false);
  const transcriptRef = useRef("");
  const finalTranscriptRef = useRef("");
  const interimTranscriptRef = useRef("");
  const busyRef = useRef(false);
  const silenceTimerRef = useRef(null);
  const maxAnswerTimerRef = useRef(null);
  const firstSpeechAtRef = useRef(0);
  const voiceActiveRef = useRef(false);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const data = await getInterviewSession(sessionId);

        if (active) {
          setSession(data);

          if (data.status === "TERMINATED") {
            integrityTerminatedRef.current = true;
          }
        }
      } catch (e) {
        if (active) setError(getInterviewError(e));
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [sessionId]);

  const questions = session?.questions || [];
  const answeredCount = questions.filter(
    question => question.status === "ANSWERED"
  ).length;

  const currentQuestion =
    questions.find(question => question.status !== "ANSWERED") || null;

  const progress = questions.length
    ? Math.round((answeredCount / questions.length) * 100)
    : 0;

  const isCompleted = session?.status === "COMPLETED";
  const isTerminated = session?.status === "TERMINATED";

  const score = useMemo(
    () => Number(session?.score || 0).toFixed(1),
    [session?.score]
  );

  const stopVoice = useCallback(() => {
    shouldListenRef.current = false;
    pendingSubmitRef.current = false;

    window.clearTimeout(silenceTimerRef.current);
    window.clearTimeout(maxAnswerTimerRef.current);

    if (recognitionRef.current) {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      recognition.onend = null;

      try {
        recognition.stop();
      } catch {
        // Recognition may already have stopped.
      }
    }

    window.speechSynthesis?.cancel();
  }, []);

  // The backend remains the authority for completed/terminated status.
  const finishFromServer = useCallback(async (updated) => {
    if (!updated) return;

    if (updated.status === "TERMINATED") {
      integrityTerminatedRef.current = true;
    }

    setSession(updated);

    if (
      updated.status !== "TERMINATED" &&
      updated.status !== "COMPLETED"
    ) {
      return;
    }

    voiceActiveRef.current = false;
    stopVoice();

    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // Fullscreen may already have been exited.
      }
    }

    setFocusReady(false);
    setIntegrityReady(false);
  }, [stopVoice]);

  // Queue integrity requests so simultaneous events are not lost.
  // The backend calculates event points and decides whether to terminate.
  const registerIntegrityWarning = useCallback((reason) => {
    if (integrityTerminatedRef.current) return;

    const eventType = typeof reason === "string"
      ? ({
          "Exited fullscreen mode": "FULLSCREEN_EXIT",
          "Clipboard copy blocked": "COPY_ATTEMPT",
          "Clipboard cut blocked": "CUT_ATTEMPT",
          "Clipboard paste blocked": "PASTE_ATTEMPT",
          "Context menu blocked": "CONTEXT_MENU_ATTEMPT"
        }[reason] || "BROWSER_RESTRICTION")
      : reason?.type || "CAMERA_INTEGRITY_SIGNAL";

    const details = typeof reason === "string"
      ? reason
      : reason?.message || "Integrity signal detected";

    const now = Date.now();
    const previous = integrityEventTimesRef.current[eventType] || 0;

    // Avoid repeatedly recording the same signal within two seconds.
    if (now - previous < 2000) return;

    integrityEventTimesRef.current[eventType] = now;

    setIntegrityWarningCount(count => count + 1);

    const event = {
      eventType,
      severity: "WARNING",
      details
    };

    integrityQueueRef.current = integrityQueueRef.current
      .then(async () => {
        if (integrityTerminatedRef.current) return;

        const updated = await recordIntegrityEvent(sessionId, event);

        if (updated) {
          await finishFromServer(updated);
        }
      })
      .catch(e => {
        console.error("Could not record integrity event:", e);

        setError(
          "An integrity event could not be recorded. Please check your connection."
        );
      });
  }, [sessionId, finishFromServer]);

  const submitSpokenAnswer = useCallback(async (spokenText) => {
    if (!currentQuestion || !spokenText.trim() || busyRef.current) return;

    busyRef.current = true;
    setBusy(true);
    setError("");
    setVoiceStatus("processing");

    try {
      await submitInterviewAnswer(
        sessionId,
        currentQuestion.id,
        spokenText.trim()
      );

      const updated = await getInterviewSession(sessionId);

      transcriptRef.current = "";
      finalTranscriptRef.current = "";
      interimTranscriptRef.current = "";
      setTranscript("");

      if (updated.status === "COMPLETED") {
        await finishFromServer(updated);
        setVoiceStatus("finished");
      } else {
        setSession(updated);
        setVoiceStatus("speaking");
      }
    } catch (e) {
      setError(getInterviewError(e));
      setVoiceStatus("ready");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [currentQuestion, sessionId, finishFromServer]);

  const startListening = useCallback(() => {
    const Recognition = SpeechRecognitionApi();

    if (!Recognition) {
      setVoiceError(
        "Speech recognition is not available in this browser. Use the latest desktop Chrome or Microsoft Edge."
      );
      setVoiceStatus("error");
      shouldListenRef.current = false;
      return;
    }

    if (
      !shouldListenRef.current ||
      recognitionRef.current ||
      busyRef.current
    ) return;

    try {
      const recognition = new Recognition();

      recognition.lang = "en-IN";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setVoiceStatus("listening");
        setVoiceError("");
      };

      recognition.onresult = (event) => {
        if (!firstSpeechAtRef.current) {
          firstSpeechAtRef.current = Date.now();

          maxAnswerTimerRef.current = window.setTimeout(() => {
            if (
              transcriptRef.current.trim() &&
              !pendingSubmitRef.current
            ) {
              pendingSubmitRef.current = true;
              shouldListenRef.current = false;

              try {
                recognitionRef.current?.stop();
              } catch {
                // Recognition may already have ended.
              }
            }
          }, 120000);
        }

        window.clearTimeout(silenceTimerRef.current);

        for (
          let i = event.resultIndex ?? 0;
          i < event.results.length;
          i += 1
        ) {
          const result = event.results[i];
          const phrase = result?.[0]?.transcript?.trim();

          if (!phrase) continue;

          if (result.isFinal) {
            finalTranscriptRef.current =
              `${finalTranscriptRef.current} ${phrase}`.trim();

            interimTranscriptRef.current = "";
          } else {
            interimTranscriptRef.current = phrase;
          }
        }

        const nextTranscript =
          `${finalTranscriptRef.current} ${interimTranscriptRef.current}`.trim();

        transcriptRef.current = nextTranscript;
        setTranscript(nextTranscript);

        silenceTimerRef.current = window.setTimeout(() => {
          if (
            transcriptRef.current.trim() &&
            !pendingSubmitRef.current
          ) {
            pendingSubmitRef.current = true;
            shouldListenRef.current = false;

            try {
              recognitionRef.current?.stop();
            } catch {
              // Recognition may already have ended.
            }
          }
        }, 2200);
      };

      recognition.onerror = (event) => {
        const messages = {
          "not-allowed":
            "Microphone access was blocked. Allow microphone access for localhost in Chrome site settings.",
          "service-not-allowed":
            "The browser speech service is blocked. Check browser permissions and try again.",
          "audio-capture":
            "No working microphone was found. Check your Windows input device.",
          network:
            "Chrome's speech recognition service could not connect. Check internet access and retry.",
          "no-speech":
            "No speech was detected. You can continue speaking.",
          aborted:
            "Speech capture was interrupted. Restarting the microphone…"
        };

        if (event.error === "no-speech" || event.error === "aborted") {
          setVoiceError("");
          return;
        }

        setVoiceError(
          messages[event.error] ||
          `Speech recognition failed (${event.error || "unknown error"}).`
        );

        if (
          ["not-allowed", "service-not-allowed", "audio-capture", "network"]
            .includes(event.error)
        ) {
          shouldListenRef.current = false;
          setVoiceStatus("error");
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }

        if (pendingSubmitRef.current) {
          pendingSubmitRef.current = false;

          window.clearTimeout(silenceTimerRef.current);
          window.clearTimeout(maxAnswerTimerRef.current);

          firstSpeechAtRef.current = 0;

          const spoken = transcriptRef.current;

          if (spoken.trim()) {
            submitSpokenAnswer(spoken);
          } else {
            setVoiceStatus("ready");
            setVoiceError(
              "I didn't catch an answer. Start speaking and try again."
            );
          }

          return;
        }

        if (shouldListenRef.current && !busyRef.current) {
          window.setTimeout(() => {
            if (
              shouldListenRef.current &&
              !recognitionRef.current &&
              !pendingSubmitRef.current
            ) {
              startListening();
            }
          }, 350);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (e) {
      recognitionRef.current = null;
      shouldListenRef.current = false;

      setVoiceError(
        e?.name === "InvalidStateError"
          ? "The microphone is already starting. Wait a moment and try again."
          : e?.message || "The browser could not start speech recognition."
      );

      setVoiceStatus("error");
    }
  }, [submitSpokenAnswer]);

  // AI interviewer speaks each question and then listens for the answer.
  useEffect(() => {
    if (
      !voiceStarted ||
      !focusReady ||
      !integrityReady ||
      !currentQuestion ||
      isCompleted ||
      isTerminated ||
      busy
    ) return;

    finalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    transcriptRef.current = "";
    setTranscript("");

    const utterance = new SpeechSynthesisUtterance(
      currentQuestion.questionText
    );

    utterance.lang = "en-IN";
    utterance.rate = 0.96;
    utterance.pitch = 1;

    utterance.onstart = () => setVoiceStatus("speaking");

    utterance.onend = () => {
      if (voiceActiveRef.current && !busyRef.current) {
        shouldListenRef.current = true;
        startListening();
      }
    };

    utterance.onerror = () => {
      setVoiceError(
        "The interviewer voice could not start. Check your browser's speech settings."
      );
      setVoiceStatus("error");
    };

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);

    return () => {
      utterance.onend = null;
      window.speechSynthesis.cancel();
    };
  }, [
    currentQuestion?.id,
    voiceStarted,
    focusReady,
    integrityReady,
    isCompleted,
    isTerminated,
    busy,
    startListening
  ]);

  useEffect(() => {
    const onFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener("fullscreenchange", onFullscreen);

    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, []);

  // Record browser restriction and focus events.
  // Refreshing or closing the tab does NOT terminate the interview.
  useEffect(() => {
    if (!focusReady || isCompleted || isTerminated) return;

    const onVisibility = () => {
      if (document.hidden) {
        registerIntegrityWarning({
          type: "TAB_SWITCH",
          message: "Candidate switched away from the interview tab."
        });
      }
    };

    const onBlur = () => {
      if (!document.hidden) {
        registerIntegrityWarning({
          type: "WINDOW_BLUR",
          message: "Interview browser window lost focus."
        });
      }
    };

    const onFullscreenExit = () => {
      if (!document.fullscreenElement) {
        registerIntegrityWarning({
          type: "FULLSCREEN_EXIT",
          message: "Candidate exited fullscreen mode."
        });
      }
    };

    const block = (event, type, message) => {
      event.preventDefault();
      registerIntegrityWarning({ type, message });
    };

    const onCopy = event =>
      block(event, "COPY_ATTEMPT", "Clipboard copy attempt blocked.");

    const onCut = event =>
      block(event, "CUT_ATTEMPT", "Clipboard cut attempt blocked.");

    const onPaste = event =>
      block(event, "PASTE_ATTEMPT", "Clipboard paste attempt blocked.");

    const onContext = event =>
      block(event, "CONTEXT_MENU_ATTEMPT", "Context menu attempt blocked.");

    const onKeyDown = event => {
      const key = (event.key || "").toLowerCase();

      const clipboardShortcut =
        (event.ctrlKey || event.metaKey) &&
        ["c", "x", "v"].includes(key);

      const blockedCombo =
        (event.ctrlKey || event.metaKey) &&
        ["c", "x", "v", "a", "p", "s", "r", "w", "t", "l"].includes(key);

      const blockedNav =
        event.altKey &&
        ["arrowleft", "arrowright"].includes(key);

      const blockedReload =
        key === "f5" || (event.ctrlKey && key === "r");

      if (blockedCombo || blockedNav || blockedReload || key === "escape") {
        event.preventDefault();
        event.stopPropagation();

        if (clipboardShortcut) {
          registerIntegrityWarning({
            type: "CLIPBOARD_SHORTCUT",
            message: `Blocked keyboard clipboard shortcut: ${key.toUpperCase()}`
          });
        } else if (key === "escape") {
          registerIntegrityWarning({
            type: "FULLSCREEN_EXIT_ATTEMPT",
            message: "Attempted to exit fullscreen focus mode."
          });
        } else {
          registerIntegrityWarning({
            type: "BROWSER_RESTRICTION",
            message: "Restricted browser keyboard shortcut attempted."
          });
        }
      }
    };

    const onPopState = () => {
      window.history.pushState(
        { interviewLock: true },
        "",
        window.location.href
      );

      registerIntegrityWarning({
        type: "NAVIGATION_ATTEMPT",
        message: "Attempted to navigate away from the active interview."
      });
    };

    window.history.pushState(
      { interviewLock: true },
      "",
      window.location.href
    );

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("blur", onBlur);

    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreenExit);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    document.addEventListener("contextmenu", onContext);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("blur", onBlur);

      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreenExit);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("contextmenu", onContext);
    };
  }, [
    focusReady,
    isCompleted,
    isTerminated,
    registerIntegrityWarning
  ]);

  useEffect(() => {
    return () => {
      voiceActiveRef.current = false;
      stopVoice();
    };
  }, [stopVoice]);

  async function enterFocusMode() {
    setBusy(true);
    setError("");
    setVoiceError("");

    try {
      if (!window.speechSynthesis || !SpeechRecognitionApi()) {
        throw new Error(
          "Voice interview requires the latest desktop Chrome or Microsoft Edge."
        );
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          "Camera and microphone access require localhost or a secure HTTPS connection."
        );
      }

      if (!document.fullscreenElement) {
        if (!document.documentElement.requestFullscreen) {
          throw new Error("Fullscreen is not supported by this browser.");
        }

        await document.documentElement.requestFullscreen();
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 }
        }
      });

      stream.getTracks().forEach(track => track.stop());

      setIsFullscreen(Boolean(document.fullscreenElement));
      setIntegrityReady(false);
      setFocusReady(true);
      setVoiceStarted(true);

      integrityTerminatedRef.current = false;
      integrityEventTimesRef.current = {};
      integrityQueueRef.current = Promise.resolve();

      setIntegrityWarningCount(0);

      voiceActiveRef.current = true;
      setVoiceStatus("ready");
    } catch (e) {
      setVoiceError(
        e?.name === "NotAllowedError"
          ? "Microphone or camera permission was denied. Allow access using the icon beside the browser address bar."
          : e?.name === "NotFoundError"
            ? "No microphone or camera was found. Connect the required device and try again."
            : e?.name === "NotReadableError"
              ? "The microphone or camera is busy. Close apps such as Teams or Zoom and retry."
              : e?.message || "Could not enter interview focus mode."
      );
    } finally {
      setBusy(false);
    }
  }

  function retryVoice() {
    setVoiceError("");
    shouldListenRef.current = true;
    startListening();
  }

  async function finishInterview() {
    if (answeredCount !== questions.length || !questions.length) return;

    setBusy(true);
    setError("");

    try {
      const result = await completeInterview(sessionId);

      await finishFromServer(result);
      setVoiceStatus("finished");
    } catch (e) {
      setError(getInterviewError(e));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <main className="sa-nexora-room">
        <div className="sa-nexora-state">
          <LoaderCircle className="sa-spin" />
          Preparing your interview...
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="sa-nexora-room">
        <div className="sa-nexora-alert">
          <AlertCircle />
          {error || "Interview session could not be found."}
        </div>

        <button
          className="sa-nexora-button secondary"
          onClick={() => navigate("/dashboard/interviews")}
        >
          Back to interviews
        </button>
      </main>
    );
  }

  if (!isCompleted && !isTerminated && !focusReady) {
    return (
      <main className="sa-nexora-gate">
        <div className="sa-nexora-gate-orbit">
          <div><ShieldCheck size={34} /></div>
        </div>

        <div className="sa-nexora-eyebrow">
          SKILLARENA SECURE INTERVIEW SPACE
        </div>

        <h1>Ready to begin?</h1>

        <p>
          Your voice interview will start in fullscreen. The interviewer
          will speak each question, then listen to your spoken answer
          automatically.
        </p>

        <div className="sa-nexora-gate-checks">
          <span><ShieldCheck size={15} /> Fullscreen focus</span>
          <span><Mic size={15} /> Microphone required</span>
          <span><ShieldCheck size={15} /> Camera monitoring required</span>
          <span><Sparkles size={15} /> AI interviewer ready</span>
        </div>

        {error && (
          <div className="sa-nexora-alert">
            <AlertCircle size={17} />{error}
          </div>
        )}

        {voiceError && (
          <div className="sa-nexora-alert">
            <AlertCircle size={17} />{voiceError}
          </div>
        )}

        <button
          className="sa-nexora-button primary"
          onClick={enterFocusMode}
          disabled={busy}
        >
          {busy
            ? <LoaderCircle className="sa-spin" size={17} />
            : <Maximize2 size={17} />}

          {busy
            ? "Preparing voice interview..."
            : "Enter fullscreen & start voice interview"}
        </button>

        <div className="sa-nexora-gate-back">
          Your dashboard and account controls are unavailable during
          the interview.
        </div>

        <small>
          Voice input uses browser speech recognition. Only the recognized
          text answer is sent to SkillArena; raw audio is not uploaded by
          this page. Use a recent desktop Chrome or Edge browser.
        </small>
      </main>
    );
  }

  return (
    <main className="sa-nexora-room">
      <header className="sa-nexora-topline">
        <div>
          <div className="sa-nexora-eyebrow">LIVE VOICE INTERVIEW</div>
          <h1>AI Interview Session</h1>
          <p>
            Session #{session.id} · {session.status.replaceAll("_", " ")}
          </p>
        </div>

        <div className="sa-nexora-top-actions">
          <span className="sa-nexora-focus">
            <ShieldCheck size={15} />
            {isFullscreen ? "Focus mode active" : "Fullscreen exited"}
          </span>

          <span className="sa-nexora-focus">
            Warnings {integrityWarningCount}
          </span>
        </div>
      </header>

      {error && (
        <div className="sa-nexora-alert">
          <AlertCircle size={17} />{error}
        </div>
      )}

      {!isCompleted && !isTerminated && (
        <section className="sa-nexora-progress">
          <div>
            <span>Interview progress</span>
            <strong>
              {answeredCount} <small>/ {questions.length} questions</small>
            </strong>
          </div>

          <div className="sa-nexora-progress-track">
            <span style={{ width: `${progress}%` }} />
          </div>
        </section>
      )}

      {(isCompleted || isTerminated) ? (
        <section className="sa-nexora-finish">
          <div className="sa-nexora-finish-icon">
            <CheckCircle2 size={32} />
          </div>

          <div className="sa-nexora-eyebrow">
            {isTerminated ? "SESSION TERMINATED" : "SESSION COMPLETE"}
          </div>

          <h2>
            {isTerminated
              ? "This interview has ended."
              : "You have completed this interview."}
          </h2>

          <p>
            {isTerminated
              ? `This session was submitted automatically. Reason: ${session.terminationReason || session.feedback || "Integrity policy triggered"}. The evaluation of submitted answers is available in your report.`
              : "Your interview has been completed and evaluated. Your evaluation summary is ready."}
          </p>

          <div className="sa-nexora-score">
            <strong>{score}</strong>
            <span>
              {isTerminated
                ? "/ 10 partial average"
                : "/ 10 average score"}
            </span>
          </div>

          <div className="sa-nexora-result-summary">
            <div>
              <span>FINAL STATUS</span>
              <strong>
                {isTerminated
                  ? "Automatically terminated"
                  : "Successfully completed"}
              </strong>
            </div>

            {isTerminated && (
              <div>
                <span>TERMINATION REASON</span>
                <strong>
                  {session.terminationReason ||
                    session.feedback ||
                    "Integrity policy triggered"}
                </strong>
              </div>
            )}

            <div>
              <span>EVALUATION</span>
              <strong>
                {session.evaluation?.feedback ||
                  session.evaluationFeedback ||
                  session.overallFeedback ||
                  (isTerminated
                    ? "Submitted answers were evaluated. Open your report for the evaluation details."
                    : "Your interview evaluation has been saved.")}
              </strong>
            </div>
          </div>

          <Link className="sa-nexora-button primary" to="/dashboard/reports">
            View interview evaluation <ArrowRight size={16} />
          </Link>
        </section>
      ) : !currentQuestion && questions.length > 0 ? (
        <section className="sa-nexora-live-card sa-nexora-all-answered">
          <div className="sa-nexora-finish-icon">
            <CheckCircle2 size={30} />
          </div>

          <div className="sa-nexora-eyebrow">ALL ANSWERS SUBMITTED</div>

          <h2>You're ready to complete the interview.</h2>

          <p>
            Every question has been answered and evaluated.
            Complete the session to save your final result.
          </p>

          <button
            className="sa-nexora-button primary"
            onClick={finishInterview}
            disabled={busy}
          >
            {busy
              ? <LoaderCircle className="sa-spin" size={16} />
              : <CheckCircle2 size={16} />}
            Complete interview
          </button>
        </section>
      ) : currentQuestion ? (
        <section className="sa-nexora-live-card">
          <InterviewIntegrityMonitor
            onReady={() => setIntegrityReady(true)}
            onWarning={registerIntegrityWarning}
            onTerminated={(event) =>
              registerIntegrityWarning({
                type: "CAMERA_MONITOR_ERROR",
                message:
                  event?.reason ||
                  "Camera monitoring encountered an error."
              })
            }
          />

          <div className="sa-nexora-question-head">
            <span>
              {currentQuestion.followUp
                ? "ADAPTIVE FOLLOW-UP"
                : `QUESTION ${currentQuestion.questionOrder} OF ${questions.length}`}
            </span>

            <span>
              {currentQuestion.status === "ANSWERED" ? "ANSWERED" : "LIVE"}
            </span>
          </div>

          <div
            className={`sa-nexora-voice-orb ${
              voiceStatus === "speaking"
                ? "speaking"
                : voiceStatus === "listening"
                  ? "listening"
                  : ""
            }`}
          >
            {voiceStatus === "speaking"
              ? <Volume2 size={32} />
              : voiceStatus === "processing"
                ? <LoaderCircle className="sa-spin" size={32} />
                : <Mic size={32} />}
          </div>

          <div className="sa-nexora-voice-state">
            {voiceStatus === "speaking"
              ? "AI INTERVIEWER IS SPEAKING"
              : voiceStatus === "listening"
                ? "LISTENING TO YOUR ANSWER"
                : voiceStatus === "processing"
                  ? "PROCESSING YOUR ANSWER"
                  : voiceStatus === "error"
                    ? "VOICE INPUT NEEDS ATTENTION"
                    : "VOICE INTERVIEW READY"}
          </div>

          <h2>{currentQuestion.questionText}</h2>

          <div className="sa-nexora-transcript">
            <div>LIVE TRANSCRIPT</div>
            <p>
              {transcript ||
                (voiceStatus === "listening"
                  ? "I'm listening..."
                  : "Your spoken answer will appear here.")}
            </p>
          </div>

          {voiceError && (
            <div className="sa-nexora-alert">
              <AlertCircle size={16} />{voiceError}
            </div>
          )}

          <div className="sa-nexora-live-footer">
            <span>
              {voiceStatus === "listening"
                ? "Your answer submits after 2 seconds of silence (maximum 2 minutes)."
                : voiceStatus === "processing"
                  ? "Submitting your response securely..."
                  : "The interviewer will listen automatically after asking the question."}
            </span>

            {voiceStatus === "error" && (
              <button
                className="sa-nexora-button secondary"
                onClick={retryVoice}
              >
                <Mic size={15} /> Try microphone again
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="sa-nexora-state">
          No questions were returned for this interview.
          Return to Interviews and start another session.
        </div>
      )}

      <footer className="sa-nexora-footnote">
        <Headphones size={15} />
        Speak naturally and explain your reasoning. Follow-up questions
        may be generated from your answers. Scores and feedback are
        revealed only after the interview ends.
      </footer>
    </main>
  );
}
