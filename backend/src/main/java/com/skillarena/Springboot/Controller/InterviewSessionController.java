
package com.skillarena.Springboot.Controller;

import java.util.List;
import java.util.Map;

import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.*;

import jakarta.validation.Valid;

import com.skillarena.Springboot.DTO.*;
import com.skillarena.Springboot.Service.InterviewSessionService;

@RestController
@RequestMapping("/api/interviews")
public class InterviewSessionController {

    private final InterviewSessionService service;

    public InterviewSessionController(
            InterviewSessionService service) {
        this.service = service;
    }

    // GET LOGGED-IN USER EMAIL

    private String email() {
        return SecurityContextHolder
                .getContext()
                .getAuthentication()
                .getName();
    }

    // START INTERVIEW

    @PostMapping("/start/{configId}")
    public InterviewSessionResponse start(
            @PathVariable Long configId) {

        return service.startInterview(
                configId,
                email());
    }

    // GET INTERVIEW SESSION

    @GetMapping("/session/{sessionId}")
    public InterviewSessionResponse get(
            @PathVariable Long sessionId) {

        return service.getSession(
                sessionId,
                email());
    }

    // SUBMIT ANSWER

    @PostMapping("/session/{sessionId}/answers")
    public QuestionSubmissionResponse answer(
            @PathVariable Long sessionId,
            @Valid @RequestBody QuestionAnswerRequest request) {

        return service.submitQuestion(
                sessionId,
                request,
                email());
    }

    // COMPLETE INTERVIEW

    @PostMapping("/session/{sessionId}/complete")
    public InterviewSessionResponse complete(
            @PathVariable Long sessionId) {

        return service.completeInterview(
                sessionId,
                email());
    }

    // RECORD INTEGRITY EVENT

    @PostMapping("/session/{sessionId}/integrity-events")
    public InterviewSessionResponse integrity(
            @PathVariable Long sessionId,
            @Valid @RequestBody IntegrityEventRequest request) {

        return service.recordIntegrityEvent(
                sessionId,
                email(),
                request);
    }

    // TERMINATE INTERVIEW

    @PostMapping("/session/{sessionId}/terminate")
    public InterviewSessionResponse terminate(
            @PathVariable Long sessionId,
            @RequestBody(required = false) Map<String, String> body) {

        String reason = body == null
                ? null
                : body.get("reason");

        return service.terminateInterview(
                sessionId,
                email(),
                reason);
    }

    // INTERVIEW HISTORY

    @GetMapping("/history")
    public List<InterviewSessionResponse> history() {

        return service.getMyInterviews(email());
    }
}
